import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

import MarkdownIt from "markdown-it";

import { formatSize } from "@/lib/format";
import { splitName } from "@/lib/names";
import { nameOfPair } from "@/lib/sets";
import {
  derivePreview,
  PreviewBusyError,
  PreviewSourceUnavailableError,
  type PreviewExtraction,
} from "./preview-renderers";
import {
  ASK_AGAIN_SCRIPT,
  COMPARE_SCRIPT,
  scriptSources,
} from "./preview-scripts";
import type { FileService } from "./service";
import { sanitizePublicText } from "./text-safety";
import type { ImageSize, StoredFile } from "./types";
import { readVideoSize } from "./video-size";

export const PREVIEW_CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The picture from before, and how the two go together. */
export interface Comparison {
  file: StoredFile;
  how: "over" | "beside";
}

/** What a page shows besides the file itself. */
export interface PageExtras {
  before?: Comparison | null;
  /** The person is signed in, so their library can show it too. */
  inLibrary?: boolean;
  /** Nobody can tell yet whether they are signed in. */
  asksAgain?: boolean;
}

function scriptsFor(extras: PageExtras): string[] {
  return [
    ...(extras.before?.how === "over" ? [COMPARE_SCRIPT] : []),
    ...(extras.asksAgain ? [ASK_AGAIN_SCRIPT] : []),
  ];
}

/** Allows no script at all, unless the page has one of its own. */
export function previewPolicy(extras: PageExtras): string {
  // A page that asks again may get a second picture, and the line with it. It
  // says so whether or not there is one, or it would give that away.
  const scripts = extras.asksAgain
    ? [COMPARE_SCRIPT, ASK_AGAIN_SCRIPT]
    : scriptsFor(extras);
  return [
    PREVIEW_CONTENT_SECURITY_POLICY,
    ...(scripts.length > 0 ? [`script-src ${scriptSources(scripts)}`] : []),
    ...(extras.asksAgain ? ["connect-src 'self'"] : []),
  ].join("; ");
}

const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;
const MAX_CACHED_MARKDOWN_CHARACTERS = 4 * 1024 * 1024;
// Where the preview worker stops listing an archive.
const MAX_LISTED_ARCHIVE_ENTRIES = 12;
const MAX_LISTED_ARCHIVE_BYTES = 1024 * 1024;
// Two pictures lie over each other only if their proportions are this close.
const MAX_DIFFERENCE = 0.012;
// Room for the line, its handle and a word on either side.
const MIN_PAIR_WIDTH = 200;
const ALLOWED_URL_SCHEMES = new Set(["http", "https", "mailto"]);

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isMarkdown(file: StoredFile): boolean {
  return (
    file.mimeType === "text/markdown" ||
    file.mimeType === "text/x-markdown" ||
    /\.(?:md|markdown|mdown|mkd)$/iu.test(file.name)
  );
}

function isTextPreview(file: StoredFile): boolean {
  return (
    file.mimeType.startsWith("text/") ||
    file.mimeType === "application/json" ||
    file.mimeType === "application/xml" ||
    file.mimeType.endsWith("+json") ||
    file.mimeType.endsWith("+xml") ||
    file.mimeType === "image/svg+xml"
  );
}

async function readTextPreview(
  service: FileService,
  file: StoredFile,
): Promise<string> {
  const handle = await open(service.storagePath(file), "r");
  try {
    const buffer = Buffer.alloc(Math.min(file.size, MAX_TEXT_PREVIEW_BYTES));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

function decodedUrlForValidation(value: string): string | null {
  let decoded = value.trim();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      return null;
    }
  }
  return decoded.replace(/[\u0000-\u0020\u007f]+/gu, "").toLowerCase();
}

function isSafeMarkdownUrl(value: string): boolean {
  const decoded = decodedUrlForValidation(value);
  if (!decoded || decoded.startsWith("//") || decoded.startsWith("\\\\")) {
    return false;
  }
  if (decoded.includes("\\")) return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/u.exec(decoded)?.[1];
  return scheme === undefined || ALLOWED_URL_SCHEMES.has(scheme);
}

function createMarkdownRenderer() {
  const markdown = new MarkdownIt({
    breaks: false,
    html: false,
    linkify: true,
    typographer: false,
  });

  markdown.validateLink = isSafeMarkdownUrl;

  const defaultLinkOpen =
    markdown.renderer.rules.link_open ??
    ((tokens, index, options, _environment, renderer) =>
      renderer.renderToken(tokens, index, options));
  markdown.renderer.rules.link_open = (
    tokens,
    index,
    options,
    environment,
    renderer,
  ) => {
    tokens[index]?.attrSet("rel", "nofollow noopener noreferrer");
    return defaultLinkOpen(tokens, index, options, environment, renderer);
  };

  markdown.renderer.rules.image = (tokens, index) => {
    const content = tokens[index]?.content.trim() ?? "";
    const label = content.length > 0 ? content : "Unlabeled image";
    return `<span class="image-alt" role="img" aria-label="Image omitted: ${escapeHtml(label)}">[Image omitted: ${escapeHtml(label)}]</span>`;
  };

  const defaultFence = markdown.renderer.rules.fence;
  markdown.renderer.rules.fence = (
    tokens,
    index,
    options,
    environment,
    renderer,
  ) => {
    const rendered = defaultFence
      ? defaultFence(tokens, index, options, environment, renderer)
      : renderer.renderToken(tokens, index, options);
    return `<div class="code-scroll" role="region" aria-label="Code block" tabindex="0">${rendered}</div>`;
  };

  const defaultCodeBlock = markdown.renderer.rules.code_block;
  markdown.renderer.rules.code_block = (
    tokens,
    index,
    options,
    environment,
    renderer,
  ) => {
    const rendered = defaultCodeBlock
      ? defaultCodeBlock(tokens, index, options, environment, renderer)
      : `<pre><code>${escapeHtml(tokens[index]?.content ?? "")}</code></pre>`;
    return `<div class="code-scroll" role="region" aria-label="Code block" tabindex="0">${rendered}</div>`;
  };

  const defaultTableOpen = markdown.renderer.rules.table_open;
  markdown.renderer.rules.table_open = (
    tokens,
    index,
    options,
    environment,
    renderer,
  ) =>
    `<div class="table-scroll" role="region" aria-label="Table" tabindex="0">${
      defaultTableOpen
        ? defaultTableOpen(tokens, index, options, environment, renderer)
        : renderer.renderToken(tokens, index, options)
    }`;
  markdown.renderer.rules.table_close = () => "</table></div>\n";

  markdown.core.ruler.after("inline", "task-lists", (state) => {
    for (let index = 0; index < state.tokens.length; index += 1) {
      const inline = state.tokens[index];
      if (inline?.type !== "inline" || !inline.children) continue;
      const firstText = inline.children[0];
      if (firstText?.type !== "text") continue;
      const match = /^\[([ xX])\]\s+/u.exec(firstText.content);
      if (!match) continue;

      const paragraphOpen = state.tokens[index - 1];
      const listItem = state.tokens[index - 2];
      if (
        paragraphOpen?.type !== "paragraph_open" ||
        listItem?.type !== "list_item_open"
      ) {
        continue;
      }

      firstText.content = firstText.content.slice(match[0].length);
      const checked = match[1]?.toLowerCase() === "x";
      const checkbox = new state.Token("html_inline", "", 0);
      checkbox.content = `<input type="checkbox"${checked ? " checked" : ""} disabled aria-label="${checked ? "Completed" : "Incomplete"} task"> `;
      inline.children.unshift(checkbox);
      listItem.attrJoin("class", "task-list-item");
    }
  });

  return markdown;
}

const markdownRenderer = createMarkdownRenderer();

const cachedMarkdown = new Map<string, string>();
let cachedMarkdownCharacters = 0;

/** Rendering blocks every other request, so a repeat view reuses the result. */
function renderMarkdown(source: string): string {
  const key = createHash("sha256").update(source).digest("hex");
  let html = cachedMarkdown.get(key);
  if (html === undefined) {
    html = markdownRenderer.render(source);
    cachedMarkdownCharacters += html.length;
  }
  // Setting it again moves it to the end, so the oldest view is dropped first.
  cachedMarkdown.delete(key);
  cachedMarkdown.set(key, html);
  for (const [oldest, dropped] of cachedMarkdown) {
    if (cachedMarkdownCharacters <= MAX_CACHED_MARKDOWN_CHARACTERS) break;
    cachedMarkdown.delete(oldest);
    cachedMarkdownCharacters -= dropped.length;
  }
  return html;
}

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function readPngDimensions(
  raster: Buffer,
): { width: number; height: number } | null {
  if (
    raster.length < 33 ||
    !raster.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ||
    raster.readUInt32BE(8) !== 13 ||
    raster.toString("ascii", 12, 16) !== "IHDR" ||
    crc32(raster.subarray(12, 29)) !== raster.readUInt32BE(29)
  ) {
    return null;
  }
  const width = raster.readUInt32BE(16);
  const height = raster.readUInt32BE(20);
  if (
    width < 1 ||
    height < 1 ||
    width > 1200 ||
    height > 1200 ||
    width * height > 40_000_000
  ) {
    return null;
  }
  return { width, height };
}

async function readPdfFirstPage(
  service: FileService,
  file: StoredFile,
  preparedPreview?: PreviewExtraction,
  allowDerivation = true,
): Promise<(ImageSize & { source: string }) | null> {
  let preview = preparedPreview;
  try {
    if (!preview && !allowDerivation) return null;
    preview ??= await derivePreview({
      trustedMime: file.mimeType,
      name: file.name,
      size: file.size,
      sha256: file.sha256,
      sourcePath: service.storagePath(file),
    });
  } catch (error) {
    if (
      error instanceof PreviewBusyError ||
      error instanceof PreviewSourceUnavailableError
    ) {
      return null;
    }
    throw error;
  }
  if (preview.visual.kind !== "page") return null;
  const { raster } = preview.visual;
  const dimensions = readPngDimensions(raster);
  return (
    dimensions && {
      ...dimensions,
      source: `data:image/png;base64,${raster.toString("base64")}`,
    }
  );
}

const TYPE_NAMES = new Map([
  ["application/gzip", "GZIP"],
  ["application/json", "JSON"],
  ["application/msword", "Word document"],
  ["application/pdf", "PDF"],
  ["application/vnd.ms-excel", "Excel spreadsheet"],
  ["application/vnd.ms-powerpoint", "PowerPoint presentation"],
  [
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "PowerPoint presentation",
  ],
  [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Excel spreadsheet",
  ],
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "Word document",
  ],
  ["application/xml", "XML"],
  ["application/zip", "ZIP"],
  ["audio/mpeg", "MP3 audio"],
  ["image/jpeg", "JPEG image"],
  ["image/svg+xml", "SVG image"],
  ["text/csv", "CSV"],
  ["text/html", "HTML"],
  ["text/xml", "XML"],
  ["video/quicktime", "QuickTime video"],
]);

function extensionOf(file: StoredFile): string {
  if (file.archive === "tar.gz") return "TAR";
  return (/\.([0-9a-z]{1,5})$/iu.exec(file.name)?.[1] ?? "").toUpperCase();
}

function typeName(file: StoredFile): string {
  if (file.archive === "tar.gz") return "TAR.GZ";
  if (isMarkdown(file)) return "Markdown";
  const known = TYPE_NAMES.get(file.mimeType);
  if (known) return known;
  const extension = extensionOf(file);
  if (file.mimeType === "text/plain" && ["", "TXT"].includes(extension))
    return "Plain text";
  const family = /^(?:image|video|audio)(?=\/)/u.exec(file.mimeType)?.[0];
  return `${extension} ${family ?? "file"}`
    .trim()
    .replace(/^[a-z]/u, (letter) => letter.toUpperCase());
}

/** The type only where the name on the line above doesn't say it. */
function about(file: StoredFile): string {
  const type = typeName(file);
  const size = formatSize(file.size);
  return file.name.toUpperCase().endsWith(`.${type}`)
    ? size
    : `${type}, ${size}`;
}

// Other image types show in some browsers only, so they need a stored copy.
const BROWSER_IMAGE_TYPES = new Set([
  "image/apng",
  "image/avif",
  "image/bmp",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/vnd.microsoft.icon",
  "image/webp",
  "image/x-icon",
]);

// The types whose header always gives a size, unless the file is damaged.
const SIZED_IMAGE_TYPES = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

/** Whether a PNG moves. Its type doesn't say so. */
export async function isAnimatedPng(
  service: FileService,
  file: StoredFile,
): Promise<boolean> {
  if (file.mimeType !== "image/png") return false;
  const handle = await open(service.storagePath(file), "r").catch(() => null);
  if (!handle) return false;
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const head = buffer.subarray(0, bytesRead);
    const animation = head.indexOf("acTL");
    const pixels = head.indexOf("IDAT");
    return animation !== -1 && (pixels === -1 || animation < pixels);
  } finally {
    await handle.close();
  }
}

/** A stored copy holds only the first frame, so these keep the original. */
async function mayBeAnimated(
  service: FileService,
  file: StoredFile,
): Promise<boolean> {
  return (
    ["image/gif", "image/webp", "image/apng"].includes(file.mimeType) ||
    isAnimatedPng(service, file)
  );
}

async function storedCopies(service: FileService, file: StoredFile) {
  const [small, standard] = await Promise.all([
    service.getDerivative(file.id, "small"),
    service.getDerivative(file.id, "standard"),
  ]);
  return small && standard ? { small, standard } : null;
}

/** Fits a box of a known shape on the stage, so nothing moves as it loads. */
function fit(
  size: ImageSize,
  maxWidth: number,
  scrolls: boolean,
  kind = "",
): { attributes: string; sizes: string } {
  const ratio = Number((size.width / size.height).toFixed(4));
  const classes = `fit${scrolls ? " scrolls" : ""}${kind && ` ${kind}`}`;
  const within = (room: string, bars: number) =>
    `min(${room}, ${maxWidth}px${scrolls ? "" : `, (100vh - ${bars}px) * ${ratio}`})`;
  return {
    attributes: `class="${classes}" style="--max:${maxWidth}px;--ratio:${ratio}"`,
    sizes: `(max-width: 768px) ${within("100vw", 128)}, ${within("100vw - 48px", 120)}`,
  };
}

/** A page-long screenshot would shrink to a sliver if it had to fit. */
const isLong = (size: ImageSize) => size.height > size.width * 2.5;

/** The place of a picture on the page, or of two over each other. */
function pictureBox(size: ImageSize, pair: boolean) {
  const scrolls = isLong(size);
  // The handle would hide all of an icon. Whole steps keep its pixels even.
  const times = pair ? Math.ceil(MIN_PAIR_WIDTH / size.width) : 1;
  const width = size.width * times;
  const kind = pair ? `pair${times > 1 ? " enlarged" : ""}` : "";
  return fit(size, scrolls ? Math.min(width, 1000) : width, scrolls, kind);
}

function pictureSources(
  rawUrl: string,
  copies: NonNullable<Awaited<ReturnType<typeof storedCopies>>>,
  sizes: string,
): string {
  const { small, standard } = copies;
  const source = `src="${rawUrl}/standard"`;
  return small.width < standard.width
    ? `${source} srcset="${rawUrl}/small ${small.width}w, ${rawUrl}/standard ${standard.width}w" sizes="${sizes}"`
    : source;
}

interface View {
  layout: "stage" | "reading" | "card";
  body: string;
  dimensions?: ImageSize | null;
  /** A link for the bar, next to Download. */
  action?: string;
}

function rawUrlOf(file: StoredFile): string {
  return `/raw/${encodeURIComponent(file.id)}`;
}

interface Shown {
  file: StoredFile;
  /** Its size on the page. Unknown for a few kinds, such as icons. */
  size: ImageSize | undefined;
  original: ImageSize | null;
  /** What the page can use of those there are, which are all still. */
  copies: Awaited<ReturnType<typeof storedCopies>>;
  stored: Awaited<ReturnType<typeof storedCopies>>;
}

/** What it takes to show a file as a picture. Null when no browser could. */
async function shownPicture(
  service: FileService,
  file: StoredFile,
): Promise<Shown | null> {
  const [original, animated, stored] = await Promise.all([
    service.imageDimensions(file),
    mayBeAnimated(service, file),
    storedCopies(service, file),
  ]);
  const copies = animated ? null : stored;
  if (!copies && !BROWSER_IMAGE_TYPES.has(file.mimeType)) return null;
  const size = original ?? stored?.standard;
  // Without even a readable header a browser would show a broken picture.
  if (!size && SIZED_IMAGE_TYPES.has(file.mimeType)) return null;
  return { file, size, original, copies, stored };
}

/**
 * One shape lies over the other. Pages of one width that got longer or shorter
 * go next to each other. The library decides the same way.
 */
function arrange(after: Shown, before: Shown): Comparison["how"] | null {
  const [one, other] = [after.size, before.size];
  if (!one || !other) return null;
  const alike = (a: number, b: number) => Math.abs(a / b - 1) < MAX_DIFFERENCE;
  if (alike(one.width * other.height, one.height * other.width)) return "over";
  const [now, old] = [after, before].map(
    ({ size, stored }) => (stored?.standard ?? size!).width,
  );
  return alike(now!, old!) ? "beside" : null;
}

/** How to compare two files. Null unless both are pictures that match. */
export async function comparisonOf(
  service: FileService,
  after: StoredFile,
  before: StoredFile,
): Promise<Comparison | null> {
  const files = [after, before];
  if (
    files.some(
      (file) => !file.mimeType.startsWith("image/") || isTextPreview(file),
    )
  )
    return null;
  const [now, old] = await Promise.all(
    files.map((file) => shownPicture(service, file)),
  );
  const how = now && old ? arrange(now, old) : null;
  return how && { file: before, how };
}

function pictureLink(
  { file, size, copies }: Shown,
  label: string,
  sizes: string | undefined,
  attributes: string,
): string {
  const rawUrl = rawUrlOf(file);
  const sources =
    copies && sizes ? pictureSources(rawUrl, copies, sizes) : `src="${rawUrl}"`;
  const dimensions = size
    ? ` width="${size.width}" height="${size.height}"`
    : "";
  return `<a ${attributes} href="${rawUrl}"><img ${sources} alt="${label}"${dimensions} fetchpriority="high" decoding="async"></a>`;
}

const HANDLE = `<span class="handle" role="slider" tabindex="0" aria-label="How much of the picture is from before" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50" aria-valuetext="50%"><svg width="22" height="16" viewBox="0 0 22 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 3L2.5 8 7 13M15 3l4.5 5-4.5 5"/></svg></span>`;

/** Two pages of different lengths, with their tops next to each other. */
function besideView(newer: Shown, older: Shown, escapedName: string): string {
  const sizes = [older, newer].map(({ size }) => size!);
  const scrolls = sizes.some(isLong);
  const widest = Math.max(...sizes.map((size) => size.width));
  const times = Math.ceil(MIN_PAIR_WIDTH / widest);
  const width = widest * times;
  const least = Math.min(...sizes.map((size) => size.width / size.height));
  const max = scrolls ? Math.min(width, 1000) : width;
  const shown = `(max-width: 768px) min(50vw, ${max}px), min(50vw - 36px, ${max}px)`;
  const figure = (picture: Shown, side: string, label: string) =>
    `<figure><figcaption>${side}</figcaption>${pictureLink(picture, label, shown, `class="${side.toLowerCase()}"`)}</figure>`;
  return `<div class="beside${scrolls ? " scrolls" : ""}${times > 1 ? " enlarged" : ""}" style="--max:${max}px;--ratio:${least.toFixed(4)}">${figure(older, "Before", "Before")}${figure(newer, "After", escapedName)}</div>`;
}

async function imageView(
  service: FileService,
  file: StoredFile,
  escapedName: string,
  before?: Comparison | null,
): Promise<View | null> {
  const [picture, older] = await Promise.all([
    shownPicture(service, file),
    before ? shownPicture(service, before.file) : null,
  ]);
  if (!picture) return null;
  const { size } = picture;
  if (older && before?.how === "beside")
    return {
      layout: "stage",
      body: besideView(picture, older, escapedName),
      dimensions: picture.original,
    };
  const box = size && pictureBox(size, older !== null);
  const newer = (attributes: string) =>
    pictureLink(picture, escapedName, box?.sizes, attributes);
  return {
    layout: "stage",
    // Hidden until the script runs, since the line can't be moved without it.
    body:
      older && box
        ? `<div ${box.attributes}>${newer('class="after"')}${pictureLink(older, "Before", box.sizes, 'class="before" hidden')}<div class="wipe" hidden><span class="side">Before</span><span class="side">After</span><span class="line"></span><span class="grip">${HANDLE}</span></div></div>`
        : newer(box?.attributes ?? 'class="unsized"'),
    dimensions: picture.original,
  };
}

async function videoView(
  service: FileService,
  file: StoredFile,
  rawUrl: string,
  escapedName: string,
): Promise<View> {
  const [original, poster] = await Promise.all([
    readVideoSize(service.storagePath(file)).catch(() => null),
    service.getDerivative(file.id, "standard"),
  ]);
  const size = original ?? poster ?? { width: 1280, height: 720 };
  // A still cropped to another shape would show the wrong part of the video.
  const matches =
    poster !== null &&
    Math.abs((poster.width * size.height) / (poster.height * size.width) - 1) <
      0.05;
  const box = fit(size, Math.max(size.width, 960), false);
  // Without a poster Safari stays black until play, unless given a time.
  const source = matches
    ? `src="${rawUrl}" poster="${rawUrl}/standard"`
    : `src="${rawUrl}#t=0.001"`;
  return {
    layout: "stage",
    body: `<video ${box.attributes} ${source} aria-label="${escapedName}" controls playsinline preload="metadata" width="${size.width}" height="${size.height}"></video>`,
    dimensions: original,
  };
}

async function pdfView(
  service: FileService,
  file: StoredFile,
  rawUrl: string,
  escapedName: string,
  preparedPreview?: PreviewExtraction,
  allowDerivation = true,
): Promise<View | null> {
  const copies = await storedCopies(service, file);
  const inline = copies
    ? null
    : await readPdfFirstPage(service, file, preparedPreview, allowDerivation);
  const size = copies?.standard ?? inline;
  if (!size) return null;
  const portrait = size.height > size.width;
  // 816 pixels is a Letter page at its printed size.
  const box = fit(size, portrait ? 816 : 1200, portrait);
  const sources = copies
    ? pictureSources(rawUrl, copies, box.sizes)
    : `src="${inline!.source}"`;
  return {
    layout: "stage",
    body: `<a ${box.attributes} href="${rawUrl}"><img class="pdf-page-preview" ${sources} alt="First page of ${escapedName}" width="${size.width}" height="${size.height}" fetchpriority="high" decoding="async"></a>`,
    action: `<a class="button plain open-pdf" href="${rawUrl}">Open PDF</a>`,
  };
}

function fileIcon(file: StoredFile): string {
  return `<svg class="file-icon" viewBox="0 0 72 88" fill="none" aria-hidden="true"><path class="file-icon-sheet" d="M10 3h34l22 22v54a6 6 0 0 1-6 6H10a6 6 0 0 1-6-6V9a6 6 0 0 1 6-6z"/><path class="file-icon-fold" d="M44 3v16a6 6 0 0 0 6 6h16"/><text x="35" y="66" text-anchor="middle">${escapeHtml(extensionOf(file))}</text></svg>`;
}

function archiveContents(
  file: StoredFile,
  preview?: PreviewExtraction,
): string {
  if (preview?.visual.kind !== "archive") return "";
  const { entries } = preview.visual;
  const partial =
    entries.length >= MAX_LISTED_ARCHIVE_ENTRIES ||
    file.size > MAX_LISTED_ARCHIVE_BYTES;
  const first = entries.length === 1 ? "file" : `${entries.length} files`;
  const title = partial ? `First ${first} inside` : "Inside";
  const items = entries
    .map((entry) => `<li>${escapeHtml(sanitizePublicText(entry, 300))}</li>`)
    .join("");
  return `<section class="inside"><h2>${title}</h2><ul>${items}</ul></section>`;
}

async function viewOf(
  service: FileService,
  file: StoredFile,
  rawUrl: string,
  escapedName: string,
  preparedPreview?: PreviewExtraction,
  allowDerivation = true,
  before?: Comparison | null,
): Promise<View> {
  if (isTextPreview(file) && file.size > 0) {
    const text = await readTextPreview(service, file);
    const notice =
      file.size > MAX_TEXT_PREVIEW_BYTES
        ? '<p class="truncation-notice" role="status">Preview truncated at 256 KiB.</p>'
        : "";
    return {
      layout: "reading",
      body: isMarkdown(file)
        ? `<article class="markdown-body">${renderMarkdown(text)}</article>${notice}`
        : `<pre class="text-preview">${escapeHtml(text)}</pre>${notice}`,
    };
  }
  if (file.mimeType.startsWith("audio/")) {
    return {
      layout: "stage",
      body: `${fileIcon(file)}<audio src="${rawUrl}" aria-label="${escapedName}" controls preload="metadata"></audio>`,
    };
  }
  let view: View | null = null;
  if (file.mimeType.startsWith("image/"))
    view = await imageView(service, file, escapedName, before);
  else if (file.mimeType.startsWith("video/"))
    view = await videoView(service, file, rawUrl, escapedName);
  else if (file.mimeType === "application/pdf")
    view = await pdfView(
      service,
      file,
      rawUrl,
      escapedName,
      preparedPreview,
      allowDerivation,
    );
  return (
    view ?? {
      layout: "card",
      body: `${fileIcon(file)}
      <h1 class="file-title" dir="auto">${escapedName}</h1>
      <p class="file-about">${escapeHtml(about(file))}</p>
      ${downloadButton(rawUrl, escapedName)}
      ${archiveContents(file, preparedPreview)}`,
    }
  );
}

function downloadButton(rawUrl: string, escapedName: string): string {
  return `<a class="button raw-action" href="${rawUrl}" download="${escapedName}">Download</a>`;
}

/** Keeps the end of a long name in view, cut where the app cuts it. */
function shortenedName(name: string): string {
  const [start, end] = splitName(name);
  if (!end) return escapeHtml(name);
  // The two parts would be read out and copied with a break between them, so
  // the whole name lies over them, unseen, for screen readers and selection.
  return `<span class="name-whole">${escapeHtml(name)}</span><span class="name-start" aria-hidden="true">${escapeHtml(start)}</span><span class="name-end" aria-hidden="true">${escapeHtml(end)}</span>`;
}

/** Phones have room for this in place of the words. */
function icon(path: string): string {
  return `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
}

function libraryLink(file: StoredFile): string {
  return `<a class="button plain library" href="/files?sel=${encodeURIComponent(file.id)}"><span>Open in library</span>${icon("M3.5 3.5h5v5h-5zM11.5 3.5h5v5h-5zM3.5 11.5h5v5h-5zM11.5 11.5h5v5h-5z")}</a>`;
}

const SIDES = `<div class="sides" role="group" aria-label="Before and after" hidden>${[
  "Before",
  "Compare",
  "After",
]
  .map(
    (side) =>
      `<button type="button" value="${side.toLowerCase()}" data-text="${side}" aria-pressed="${side === "Compare"}">${side}</button>`,
  )
  .join("")}</div>`;

// The reader's time zone is unknown here, so the time names its own.
const UPLOADED_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function detailsControl(file: StoredFile, view: View, named: boolean): string {
  const facts = [
    // The bar shortens a long one, and a phone has no pointer to hover with.
    ...(!named || splitName(file.name)[1]
      ? [["Name", `<span dir="auto">${escapeHtml(file.name)}</span>`]]
      : []),
    ["Type", escapeHtml(typeName(file))],
    ["Size", formatSize(file.size)],
    ...(view.dimensions
      ? [["Dimensions", `${view.dimensions.width} × ${view.dimensions.height}`]]
      : []),
    [
      "Uploaded",
      `<time datetime="${escapeHtml(file.createdAt)}">${UPLOADED_FORMAT.format(new Date(file.createdAt))} UTC</time>`,
    ],
    ["SHA-256", `<span class="hash">${escapeHtml(file.sha256)}</span>`],
  ]
    .map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`)
    .join("");
  return `<details class="details">
        <summary class="button plain"><span>Details</span>${icon("M10 9.2V14M10 6.4v.1M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z")}</summary>
        <dl class="facts">${facts}</dl>
      </details>`;
}

// The app's own colours, sizes and controls, from src/styles/globals.css.
const STYLES = `
      @property --at { syntax: "<percentage>"; inherits: true; initial-value: 0%; }
      :root {
        color-scheme: light dark;
        --ground: #f4f4f5;
        --fill: #e6e6e9;
        --fill-hover: #dbdbdf;
        --raised: #ffffff;
        --sheet: #f4f4f5;
        --thumb: #ffffff;
        --ink: #18181b;
        --ink-2: #606068;
        --line: rgb(0 0 0 / 0.08);
        --edge: rgb(0 0 0 / 0.1);
        --control-edge: #85858c;
        --accent: #2f6fed;
        --on-ink: #ffffff;
        --ink-hover: #36363b;
        --shadow: 0 0 0 1px rgb(0 0 0 / 0.07), 0 16px 48px rgb(0 0 0 / 0.18);
        --thumb-shadow: 0 1px 2px rgb(0 0 0 / 0.12);
        --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
        --margin: 24px;
        --bar-height: 64px;
        --glide: cubic-bezier(0.2, 0.8, 0.2, 1);
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --ground: #1d1d20;
          --fill: #2b2b30;
          --fill-hover: #37373d;
          --raised: #2b2b30;
          --sheet: #26262a;
          --thumb: #4a4a52;
          --ink: #f5f5f6;
          --ink-2: #a6a6ae;
          --line: rgb(255 255 255 / 0.1);
          --edge: rgb(255 255 255 / 0.1);
          --control-edge: #8a8a92;
          --accent: #3b82f6;
          --on-ink: #18181b;
          --ink-hover: #d9d9dd;
          --shadow: 0 0 0 1px rgb(255 255 255 / 0.1), 0 16px 48px rgb(0 0 0 / 0.5);
          --thumb-shadow: none;
        }
      }
      *, ::before, ::after { box-sizing: border-box; }
      [hidden] { display: none !important; }
      html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
      body {
        /* What is left free around a picture: beside, above and below it. */
        --side: var(--margin);
        --gap: 24px;
        --foot: 32px;
        --screen: 100vh;
        margin: 0;
        display: flex;
        flex-direction: column;
        min-height: 100vh;
        min-height: 100dvh;
        background: var(--ground);
        color: var(--ink);
        font: 400 15px/20px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      /* The size a phone's browser has while its own bars are in view. */
      @supports (height: 100svh) { body { --screen: 100svh; } }
      h1, h2, p, dl, dd, ul { margin: 0; padding: 0; }
      a { color: inherit; -webkit-tap-highlight-color: transparent; }
      :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

      .bar {
        position: sticky;
        top: 0;
        z-index: 1;
        flex: none;
        display: flex;
        align-items: center;
        gap: 24px;
        height: var(--bar-height);
        padding: 0 var(--margin);
        background: var(--ground);
      }
      .start { flex: 1; min-width: 0; display: flex; align-items: center; gap: 14px; }
      .mark { flex: none; width: 28px; height: 28px; border-radius: 8px; background: linear-gradient(90deg, var(--ink) 50%, var(--accent) 50%); forced-color-adjust: none; }
      .file { min-width: 0; display: flex; align-items: baseline; gap: 14px; }
      .file .file-title { position: relative; display: flex; min-width: 0; font-size: 17px; line-height: 22px; font-weight: 600; white-space: pre; }
      .name-whole { position: absolute; inset: 0; overflow: hidden; color: transparent; forced-color-adjust: none; }
      .name-start, .name-end { user-select: none; -webkit-user-select: none; }
      .name-start { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .name-end, .file-size { flex: none; }
      .file-size, .file-about, .truncation-notice { color: var(--ink-2); }
      .actions { flex: none; display: flex; align-items: center; gap: 4px; }
      /* Equal parts beside it keep the control in the middle. */
      .bar:has(.sides) > :is(.start, .actions) { flex: 1 1 0; }
      /* On its own at the edge, so the word lines up with it, not its button. */
      .card .actions { margin-right: -14px; }
      .bar:has(.sides) > .actions { justify-content: flex-end; min-width: max-content; }

      .button {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-height: 40px;
        padding: 0 18px;
        border-radius: 22px;
        background: var(--ink);
        color: var(--on-ink);
        font-weight: 600;
        text-decoration: none;
        white-space: nowrap;
      }
      .plain { padding: 0 14px; background: none; color: var(--ink); font-weight: 500; }
      .plain svg { display: none; }
      .actions .raw-action { margin-left: 9px; }
      @media (hover: hover) {
        .button:hover { background: var(--ink-hover); }
        .plain:hover { background: var(--fill); }
      }
      .library { animation: fade 0.2s ease-out; }
      @keyframes fade { from { opacity: 0; } }

      summary { list-style: none; cursor: default; -webkit-tap-highlight-color: transparent; }
      summary::-webkit-details-marker { display: none; }
      [open] > .plain { background: var(--fill); }
      /* Covers the page, so a click anywhere else closes the panel. */
      [open] > summary::before { content: ""; position: fixed; inset: 0; }
      .actions > a { position: relative; z-index: 1; }
      .facts {
        position: absolute;
        z-index: 2;
        top: calc(var(--bar-height) - 4px);
        right: var(--margin);
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: 12px 20px;
        width: 380px;
        max-width: calc(100vw - 24px);
        padding: 20px;
        border-radius: 16px;
        background: var(--raised);
        box-shadow: var(--shadow);
        animation: arrive 0.14s var(--glide);
      }
      @keyframes arrive { from { opacity: 0; transform: scale(0.97); } }
      dt { color: var(--ink-2); }
      dd { min-width: 0; overflow-wrap: anywhere; }
      .hash { user-select: all; -webkit-user-select: all; }

      main { flex: 1; display: flex; flex-direction: column; width: 100%; }
      /* The handle can stick out at the edge of the screen. Not hidden, which
         would make this what it sticks to. */
      .stage main { overflow-x: clip; align-items: center; justify-content: center; gap: 24px; padding-bottom: var(--foot); }
      .fit {
        --width: min(100% - 2 * var(--side), (var(--screen) - var(--bar-height) - var(--gap) - var(--foot)) * var(--ratio), var(--max));
        flex: none;
        display: block;
        width: var(--width);
        margin: max(var(--gap), (var(--screen) - var(--bar-height) - var(--foot) - var(--width) / var(--ratio)) / 2) auto auto;
      }
      .scrolls { --width: min(100% - 2 * var(--side), var(--max)); }
      .unsized { max-width: calc(100% - 2 * var(--side)); }
      .unsized img { width: auto; max-width: 100%; border-radius: 4px; }
      .stage img, video { display: block; border-radius: 12px; }
      .stage img { width: 100%; height: auto; }
      .stage img, video { box-shadow: 0 0 0 1px var(--edge); }
      .stage a:has(img) { border-radius: 12px; }
      video { height: auto; aspect-ratio: var(--ratio); background: var(--fill); }
      audio { width: min(100% - 2 * var(--margin), 520px); }

      .fit.pair { --gap: 32px; }
      .pair {
        --at: 0%;
        position: relative;
        aspect-ratio: var(--ratio);
        border-radius: 12px;
        box-shadow: 0 0 0 1px var(--edge);
        transition: --at 0.34s var(--glide);
      }
      .pair[data-dragging] { transition: none; }
      .pair > *, .line { position: absolute; inset: 0; }
      .line { border-radius: 12px; }
      .pair a:focus-visible { outline-offset: -4px; }
      .pair img { height: 100%; border-radius: inherit; box-shadow: none; }

      .beside {
        --space: 24px;
        --each: min((100% - var(--space)) / 2, var(--max), (var(--screen) - var(--bar-height) - var(--gap) - 28px - var(--foot)) * var(--ratio));
        display: flex;
        justify-content: center;
        align-items: flex-start;
        gap: var(--space);
        width: 100%;
        margin: auto 0;
        padding: var(--gap) var(--side) 0;
      }
      .beside.scrolls { --each: min((100% - var(--space)) / 2, var(--max)); margin-top: 0; }
      .beside figure { width: var(--each); margin: 0; }
      .beside figcaption { height: 28px; }
      .beside a { display: block; }
      .enlarged img { image-rendering: pixelated; }
      /* Its own ground, or the other one would show through a see-through one. */
      .pair > .before { background: var(--ground); clip-path: inset(0 calc(100% - var(--at)) 0 0); }
      .wipe {
        container-type: size;
        touch-action: pan-y pinch-zoom;
        user-select: none;
        -webkit-user-select: none;
        animation: fade 0.2s ease-out;
      }
      .side, figcaption { color: var(--ink-2); font-weight: 500; }
      /* Both have room above a narrow picture as well. */
      .side { --inset: 0px; position: absolute; bottom: calc(100% + 8px); left: min(var(--inset), 50% - 60px); pointer-events: none; }
      .side + .side { left: auto; right: min(var(--inset), 50% - 60px); }
      .line { overflow: clip; forced-color-adjust: none; }
      .line::before {
        content: "";
        position: absolute;
        inset: 0 auto 0 calc(var(--at) - 1px);
        width: 2px;
        background: #ffffff;
        box-shadow: 0 0 8px rgb(0 0 0 / 0.4);
      }
      .grip { position: absolute; inset: 0 auto 0 var(--at); display: flex; align-items: center; width: 0; }
      .handle {
        flex: none;
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        margin-left: -22px;
        border-radius: 22px;
        background: #ffffff;
        box-shadow: 0 2px 10px rgb(0 0 0 / 0.35);
        color: #18181b;
        cursor: ew-resize;
        touch-action: none;
      }
      /* In a longer picture, where the middle of one that fits would be. */
      .scrolls .handle {
        position: sticky;
        top: calc((var(--bar-height) + var(--screen) - var(--foot)) / 2 - 22px);
        align-self: flex-start;
      }

      .sides { flex: none; display: flex; min-height: 40px; padding: 4px; border-radius: 20px; background: var(--fill); }
      .sides button {
        flex: 1 1 0;
        display: inline-grid;
        align-content: center;
        justify-items: center;
        padding: 0 16px;
        border: 0;
        border-radius: 16px;
        background: none;
        color: var(--ink-2);
        font: inherit;
        font-weight: 500;
        cursor: default;
        -webkit-tap-highlight-color: transparent;
      }
      .sides button:hover { color: var(--ink); }
      .sides [aria-pressed="true"] { background: var(--thumb); color: var(--ink); font-weight: 600; box-shadow: var(--thumb-shadow); }
      /* Bold text is wider. The hidden copy holds that width from the start. */
      .sides button::after { content: attr(data-text); height: 0; overflow: hidden; visibility: hidden; font-weight: 600; }

      .file-icon { flex: none; display: block; width: 72px; height: 88px; }
      .file-icon-sheet { fill: var(--raised); stroke: var(--control-edge); stroke-width: 2; }
      .file-icon-fold { stroke: var(--control-edge); stroke-width: 2; }
      .file-icon text { fill: var(--ink-2); font-size: 17px; font-weight: 700; }

      .card main { align-items: center; justify-content: center; padding: 24px 24px 88px; text-align: center; }
      .card main:has(.inside) { justify-content: flex-start; padding-top: min(76px, 9vh); }
      .card h1 { max-width: 560px; margin-top: 24px; font-size: 22px; line-height: 28px; font-weight: 700; letter-spacing: -0.01em; overflow-wrap: anywhere; text-wrap: balance; }
      .file-about { margin-top: 6px; }
      .card main .button { min-height: 48px; margin-top: 24px; padding: 0 28px; border-radius: 24px; font-size: 17px; }
      .inside { width: min(420px, 100%); margin-top: 48px; text-align: left; }
      .inside h2 { font-size: 17px; line-height: 22px; font-weight: 600; }
      .inside ul { list-style: none; }
      .inside li { margin-top: 12px; overflow-wrap: anywhere; }

      .reading main { display: block; max-width: 948px; margin: 0 auto; padding: 24px 24px 64px; }
      .reading main:has(.markdown-body) { max-width: 728px; }
      .text-preview { margin: 0; padding: 24px 28px; border-radius: 16px; background: var(--raised); font: 15px/24px var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 4; }
      .truncation-notice { margin-top: 24px; }
      .markdown-body { font-size: 17px; line-height: 28px; overflow-wrap: anywhere; }
      .markdown-body a { text-decoration-color: var(--control-edge); text-underline-offset: 3px; }
      .markdown-body a:hover { text-decoration-color: currentColor; }
      .markdown-body > * { margin: 20px 0 0; }
      .markdown-body :is(h1, h2, h3, h4, h5, h6) { font-size: 17px; line-height: 24px; font-weight: 600; margin-top: 28px; }
      .markdown-body h1 { font-size: 32px; line-height: 40px; font-weight: 700; letter-spacing: -0.02em; margin-top: 44px; }
      .markdown-body h2 { font-size: 22px; line-height: 28px; font-weight: 700; letter-spacing: -0.01em; margin-top: 34px; }
      .markdown-body h3 { font-size: 19px; line-height: 26px; }
      .markdown-body > :first-child { margin-top: 0; }
      .markdown-body ul { padding-left: 18px; }
      .markdown-body ol { padding-left: 26px; }
      .markdown-body li + li, .markdown-body li > :is(ul, ol) { margin-top: 6px; }
      .markdown-body li > * { margin: 12px 0 0; }
      .markdown-body li > :first-child { margin-top: 0; }
      .markdown-body li.task-list-item { list-style: none; padding-left: 8px; }
      .task-list-item input { width: 16px; height: 16px; margin: 0 6px 0 -26px; vertical-align: -2px; }
      .markdown-body blockquote { padding-left: 18px; border-left: 3px solid var(--line); color: var(--ink-2); }
      .markdown-body blockquote > * { margin: 12px 0 0; }
      .markdown-body blockquote > :first-child { margin-top: 0; }
      .markdown-body hr { height: 1px; border: 0; margin: 34px 0; background: var(--line); }
      .markdown-body code { padding: 2px 5px; border-radius: 6px; background: var(--fill); font: 0.88em var(--mono); }
      .image-alt { color: var(--ink-2); }
      .code-scroll, .table-scroll { overflow-x: auto; overscroll-behavior-inline: contain; }
      .code-scroll { border-radius: 16px; background: var(--raised); }
      .code-scroll pre { width: max-content; margin: 0; padding: 18px 20px; font: 15px/20px var(--mono); }
      .code-scroll code { padding: 0; background: none; font: inherit; }
      table { width: max-content; min-width: 100%; border-collapse: collapse; font-size: 15px; line-height: 20px; }
      th, td { max-width: 640px; padding: 10px 24px 10px 0; border-bottom: 1px solid var(--line); overflow-wrap: normal; text-align: left; vertical-align: top; }
      th { font-weight: 600; }

      @media (min-width: 1800px) {
        :root { --margin: 32px; --bar-height: 72px; }
      }
      @media (max-width: 1000px) {
        .plain:has(svg) { width: 40px; padding: 0; border-radius: 20px; }
        .plain span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
        .plain svg { display: block; }
        .card .actions { margin-right: -10px; }
      }
      /* The details have it too, and the name needs the room more. */
      @media (min-width: 769px) and (max-width: 1000px) {
        .bar:has(.sides) .file-size { display: none; }
      }
      @media (max-width: 768px), (pointer: coarse) {
        .button, .sides { min-height: 44px; }
        .plain:has(svg) { min-width: 44px; border-radius: 22px; }
        .sides { border-radius: 22px; }
        .sides button { border-radius: 18px; }
      }
      @media (max-width: 768px) {
        :root { --margin: 12px; --bar-height: 60px; }
        /* The bottom row, where a thumb reaches it. */
        body { --side: 0px; --gap: 0px; --foot: calc(56px + max(12px, env(safe-area-inset-bottom))); }
        body:has(.sides) { --foot: calc(108px + max(12px, env(safe-area-inset-bottom))); }
        .start { gap: 12px; }
        .file { flex-direction: column; align-items: stretch; gap: 0; }
        .file-size { font-size: 13px; line-height: 18px; }
        .bar:has(.file) .actions {
          position: fixed;
          inset: auto 0 0;
          flex-direction: row-reverse;
          gap: 8px;
          padding: 8px 12px max(12px, env(safe-area-inset-bottom));
          background: var(--ground);
        }
        .card .actions { margin-right: -8px; }
        .bar:has(.sides) .actions { padding-top: 60px; }
        /* The details open over everything, the control above this row too. */
        .bar:has(.file) .actions:has([open]) { z-index: 2; }
        .bar .sides { position: fixed; z-index: 1; inset: auto 12px calc(var(--foot) - 48px); }
        .bar:has(.file) .button { min-height: 48px; margin: 0; border-radius: 24px; font-size: 17px; }
        .bar:has(.file) :is(.raw-action, .open-pdf) { flex: 1 1 0; }
        .bar:has(.file) .plain { background: var(--fill); font-weight: 600; }
        .bar:has(.file) summary { width: 48px; }
        .bar:has(.file) [open] > .plain { background: var(--fill-hover); }
        .bar:has(.file) .library { position: fixed; top: 8px; right: 4px; width: 44px; min-height: 44px; background: none; }
        .bar:has(.file):has(.library) .start { padding-right: 44px; }
        .bar:has(.file) .facts {
          position: fixed;
          inset: auto 0 calc(56px + max(12px, env(safe-area-inset-bottom)));
          width: auto;
          max-width: none;
          max-height: 62vh;
          padding: 24px 16px;
          border-radius: 24px 24px 0 0;
          background: var(--sheet);
          overflow-y: auto;
          /* Keeps its shadow off the row below. */
          clip-path: inset(-64px 0 0);
        }
        .stage img, .stage a:has(img), video, .pair, .line { border-radius: 0; box-shadow: none; }
        .side { --inset: 12px; }
        .beside { --space: 8px; padding: 0 8px; }
        .stage .beside :is(a, img) { border-radius: 8px; }
        .stage .beside img { box-shadow: 0 0 0 1px var(--edge); }
        .reading main { padding: 8px 12px calc(24px + var(--foot)); }
        .reading main:has(.markdown-body) { padding: 12px 16px calc(24px + var(--foot)); }
        .text-preview { padding: 16px; }
        .markdown-body h1 { font-size: 26px; line-height: 32px; }
      }
      @media (prefers-reduced-motion: reduce) {
        *, ::before, ::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; }
      }
      @media (forced-colors: active) {
        :focus-visible { outline-color: Highlight; }
        .button, .facts, .code-scroll, .text-preview, .sides { border: 1px solid CanvasText; }
        .sides [aria-pressed="true"] { text-decoration: underline; }
        .sides [aria-pressed="true"]:not(:focus-visible) { outline: 1px solid CanvasText; }
        .handle { border: 2px solid CanvasText; }
      }
    `;

/** The browser tab's icon, the same as in the app. */
export const ICON_LINKS = `<link rel="icon" href="/favicon.ico" sizes="32x32">
    <link rel="icon" href="/icon.svg" type="image/svg+xml">
    <link rel="apple-touch-icon" href="/apple-touch-icon.png">`;

export async function renderPreview(
  service: FileService,
  file: StoredFile,
  unfurlHead = "",
  preparedPreview?: PreviewExtraction,
  allowDerivation = true,
  extras: PageExtras = {},
): Promise<string> {
  const rawUrl = rawUrlOf(file);
  const displayName = sanitizePublicText(file.name, 300) || "Untitled file";
  const escapedName = escapeHtml(displayName);
  const view = await viewOf(
    service,
    file,
    rawUrl,
    escapedName,
    preparedPreview,
    allowDerivation,
    extras.before,
  );
  // With nothing to show, the name and Download move to the middle of the page.
  const named = view.layout !== "card";
  const { before } = extras;
  // Two files have no one size, and go by what both are of.
  const title = before
    ? sanitizePublicText(nameOfPair(before.file.name, file.name), 300) ||
      displayName
    : displayName;
  const actions = [
    extras.inLibrary ? libraryLink(file) : "",
    detailsControl(file, view, !before),
    view.action ?? "",
    named ? downloadButton(rawUrl, escapedName) : "",
  ].join("");

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="${file.visibility === "public" ? "index,follow,max-image-preview:large" : "noindex,nofollow,noarchive"}">
    ${unfurlHead}
    <title>${escapedName}</title>
    ${ICON_LINKS}
    <style>${STYLES}</style>
  </head>
  <body class="${view.layout}">
    <header class="bar">
      <div class="start"><span class="mark"></span>${
        named
          ? `<div class="file">
        <h1 class="file-title" dir="auto" title="${escapeHtml(title)}">${shortenedName(title)}</h1>${
          before
            ? ""
            : `
        <span class="file-size">${formatSize(file.size)}</span>`
        }
      </div>`
          : ""
      }</div>
      ${before?.how === "over" ? SIDES : ""}
      <div class="actions">${actions}</div>
    </header>
    <main>${view.body}</main>
    ${scriptsFor(extras)
      .map((script) => `<script>${script}</script>`)
      .join("")}
  </body>
</html>`;
}
