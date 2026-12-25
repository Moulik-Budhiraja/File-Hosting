import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

import MarkdownIt from "markdown-it";

import { formatSize } from "@/lib/format";
import { splitName } from "@/lib/names";
import {
  derivePreview,
  PreviewBusyError,
  PreviewSourceUnavailableError,
  type PreviewExtraction,
} from "./preview-renderers";
import type { FileService } from "./service";
import { sanitizePublicText } from "./text-safety";
import type { ImageSize, StoredFile } from "./types";
import { readVideoSize } from "./video-size";

export const PREVIEW_CONTENT_SECURITY_POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const MAX_TEXT_PREVIEW_BYTES = 256 * 1024;
const MAX_CACHED_MARKDOWN_CHARACTERS = 4 * 1024 * 1024;
// Where the preview worker stops listing an archive.
const MAX_LISTED_ARCHIVE_ENTRIES = 12;
const MAX_LISTED_ARCHIVE_BYTES = 1024 * 1024;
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
): { attributes: string; sizes: string } {
  const ratio = Number((size.width / size.height).toFixed(4));
  return {
    attributes: `class="fit${scrolls ? " scrolls" : ""}" style="--max:${maxWidth}px;--ratio:${ratio}"`,
    sizes: `(max-width: 600px) min(100vw, ${maxWidth}px), min(100vw - 96px, ${maxWidth}px${scrolls ? "" : `, (100vh - 128px) * ${ratio}`})`,
  };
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
}

async function imageView(
  service: FileService,
  file: StoredFile,
  rawUrl: string,
  escapedName: string,
): Promise<View | null> {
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
  // A page-long screenshot would shrink to a sliver if it had to fit.
  const scrolls = size !== undefined && size.height > size.width * 2.5;
  const box =
    size &&
    fit(size, scrolls ? Math.min(size.width, 1000) : size.width, scrolls);
  const dimensions = size
    ? ` width="${size.width}" height="${size.height}"`
    : "";
  return {
    layout: "stage",
    body: `<a ${box?.attributes ?? 'class="unsized"'} href="${rawUrl}"><img ${copies && box ? pictureSources(rawUrl, copies, box.sizes) : `src="${rawUrl}"`} alt="${escapedName}"${dimensions} fetchpriority="high" decoding="async"></a>`,
    dimensions: original,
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
    body: `<a ${box.attributes} href="${rawUrl}"><img class="pdf-page-preview" ${sources} alt="First page of ${escapedName}" width="${size.width}" height="${size.height}" fetchpriority="high" decoding="async"></a><a class="open-original" href="${rawUrl}">Open PDF</a>`,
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
    view = await imageView(service, file, rawUrl, escapedName);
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

// The reader's time zone is unknown here, so the time names its own.
const UPLOADED_FORMAT = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function detailsControl(file: StoredFile, view: View): string {
  const facts = [
    // The bar shortens a long one, and a phone has no pointer to hover with.
    ...(splitName(file.name)[1]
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
        <summary><span data-text="Details">Details</span><svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M10 3.2a6.8 6.8 0 1 1 0 13.6 6.8 6.8 0 0 1 0-13.6zM10 9.3v4M10 6.6v.01"/></svg></summary>
        <dl class="facts">${facts}</dl>
      </details>`;
}

// The same colours, sizes and controls as src/styles/globals.css.
const STYLES = `
      :root {
        color-scheme: light dark;
        --ground: #ffffff;
        --side: #f5f5f7;
        --raised: #ffffff;
        --ink: #1d1d1f;
        --ink-2: #6a6a6f;
        --line: rgb(0 0 0 / 0.08);
        --edge: rgb(0 0 0 / 0.1);
        --accent: #0071e3;
        --accent-hover: #0066cc;
        --link: #0066cc;
        --paper: #ffffff;
        --paper-line: #c7c7cc;
        --shadow: 0 0 0 1px rgb(0 0 0 / 0.08), 0 12px 32px rgb(0 0 0 / 0.18);
        --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace;
      }
      @media (prefers-color-scheme: dark) {
        :root {
          --ground: #262628;
          --side: #1f1f21;
          --raised: #2f2f32;
          --ink: #f5f5f7;
          --ink-2: #a8a8ad;
          --line: rgb(255 255 255 / 0.1);
          --edge: rgb(255 255 255 / 0.12);
          --accent: #0a6fd8;
          --accent-hover: #1474dc;
          --link: #64a9ff;
          --paper: #3d3d41;
          --paper-line: #6a6a70;
          --shadow: 0 0 0 1px rgb(255 255 255 / 0.12), 0 12px 32px rgb(0 0 0 / 0.5);
        }
      }
      *, ::before, ::after { box-sizing: border-box; }
      html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
      body {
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
      .stage, .card { background: var(--side); }
      .stage:has(audio) { background: var(--ground); }
      h1, h2, p, dl, dd, ul { margin: 0; padding: 0; }
      a { color: var(--link); text-decoration: none; }
      a:hover { text-decoration: underline; }
      :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

      .bar {
        position: sticky;
        top: 0;
        z-index: 1;
        display: flex;
        align-items: center;
        gap: 18px;
        min-height: 64px;
        padding: 0 20px 0 24px;
        border-bottom: 1px solid var(--line);
        background: var(--ground);
      }
      .card .bar { justify-content: flex-end; border-color: transparent; background: none; }
      .file { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 10px; }
      .file .file-title { position: relative; display: flex; min-width: 0; font: inherit; font-size: 17px; line-height: 22px; font-weight: 600; white-space: pre; }
      .name-whole { position: absolute; inset: 0; overflow: hidden; color: transparent; forced-color-adjust: none; }
      .name-start, .name-end { user-select: none; -webkit-user-select: none; }
      .name-start { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
      .name-end, .file-size { flex: none; }
      .file-size, .file-about, .truncation-notice { color: var(--ink-2); }
      .button {
        position: relative;
        flex: none;
        display: inline-flex;
        align-items: center;
        min-height: 38px;
        padding: 0 16px;
        border-radius: 10px;
        background: var(--accent);
        color: #ffffff;
        font-weight: 600;
      }
      .button:hover { background: var(--accent-hover); text-decoration: none; }

      summary { display: flex; align-items: center; justify-content: center; min-height: 38px; color: var(--ink-2); border-radius: 10px; list-style: none; cursor: default; -webkit-tap-highlight-color: transparent; }
      summary::-webkit-details-marker { display: none; }
      summary:hover, [open] > summary { color: var(--ink); }
      [open] > summary { font-weight: 600; }
      /* Covers the page, so a click anywhere else closes the panel. */
      [open] > summary::before { content: ""; position: fixed; inset: 0; }
      summary span { display: inline-grid; }
      summary span::after { content: attr(data-text); height: 0; overflow: hidden; visibility: hidden; font-weight: 600; }
      summary svg { display: none; }
      .facts {
        position: absolute;
        top: 57px;
        right: 20px;
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: 10px 14px;
        width: 332px;
        max-width: calc(100vw - 32px);
        padding: 18px;
        border-radius: 14px;
        background: var(--raised);
        box-shadow: var(--shadow);
      }
      dt { color: var(--ink-2); }
      dd { min-width: 0; overflow-wrap: anywhere; }
      .hash { user-select: all; -webkit-user-select: all; }

      main { flex: 1; display: flex; flex-direction: column; width: 100%; }
      .stage main { align-items: center; justify-content: center; gap: 20px; padding: 32px 48px; }
      .fit { width: min(100%, var(--max), (100vh - 128px) * var(--ratio)); }
      .scrolls { width: min(100%, var(--max)); }
      .unsized { max-width: 100%; }
      .stage img, video { display: block; border-radius: 8px; }
      .stage img { width: 100%; height: auto; box-shadow: 0 0 0 1px var(--edge); }
      .stage a:has(img) { border-radius: 8px; }
      video { height: auto; aspect-ratio: var(--ratio); background: #000000; }
      audio { width: min(100%, 480px); }
      .open-original { padding: 12px; }
      .file-icon { flex: none; display: block; width: 72px; height: 88px; }
      .file-icon-sheet { fill: var(--paper); stroke: var(--paper-line); stroke-width: 2; }
      .file-icon-fold { stroke: var(--paper-line); stroke-width: 2; }
      .file-icon text { fill: var(--ink-2); font-size: 15px; font-weight: 600; }

      .card main { align-items: center; justify-content: center; padding: 24px 24px 88px; text-align: center; }
      .card main:has(.inside) { justify-content: flex-start; padding-top: min(76px, 9vh); }
      .card h1 { max-width: 560px; margin-top: 20px; font-size: 20px; line-height: 26px; font-weight: 700; letter-spacing: -0.01em; overflow-wrap: anywhere; text-wrap: balance; }
      .file-about { margin-top: 5px; }
      .card .button { min-height: 44px; margin-top: 22px; padding: 0 26px; font-size: 17px; }
      .inside { width: min(420px, 100%); margin-top: 40px; text-align: left; }
      .inside h2 { color: var(--ink-2); font-size: 13px; line-height: 18px; font-weight: 600; }
      .inside ul { list-style: none; }
      .inside li { margin-top: 12px; overflow-wrap: anywhere; }

      .reading main { display: block; max-width: 968px; margin: 0 auto; padding: 48px 24px 96px; }
      .reading main:has(.markdown-body) { max-width: 728px; }
      .text-preview { margin: 0; font: 15px/24px var(--mono); white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 4; }
      .truncation-notice { margin-top: 32px; }
      .markdown-body { font-size: 17px; line-height: 28px; overflow-wrap: anywhere; }
      .markdown-body > * { margin: 20px 0 0; }
      .markdown-body > :first-child { margin-top: 0; }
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
      .markdown-body code { padding: 2px 5px; border-radius: 5px; background: var(--side); font: 0.88em var(--mono); }
      .image-alt { color: var(--ink-2); }
      .code-scroll, .table-scroll { overflow-x: auto; overscroll-behavior-inline: contain; }
      .code-scroll { border-radius: 10px; background: var(--side); }
      .code-scroll pre { width: max-content; margin: 0; padding: 18px; font: 15px/20px var(--mono); }
      .code-scroll code { padding: 0; background: none; font: inherit; }
      table { width: max-content; min-width: 100%; border-collapse: collapse; font-size: 15px; line-height: 20px; }
      th, td { max-width: 640px; padding: 10px 24px 10px 0; border-bottom: 1px solid var(--line); overflow-wrap: normal; text-align: left; vertical-align: top; }
      th { font-weight: 600; }

      @media (max-width: 768px), (pointer: coarse) {
        .button, summary { min-height: 44px; }
      }
      @media (max-width: 768px) {
        .bar { gap: 4px; padding: 0 16px; }
        .file { flex-direction: column; align-items: stretch; gap: 0; }
        .file-size { font-size: 13px; line-height: 18px; }
        summary { width: 44px; }
        summary span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
        summary svg { display: block; }
        .facts { right: 16px; }
        .reading main { padding: 24px 16px 64px; }
        .markdown-body h1 { font-size: 26px; line-height: 32px; }
      }
      @media (max-width: 600px) {
        .stage main { padding: 0; }
        .stage main:has(.open-original, audio) { padding-bottom: 24px; }
        .fit { width: min(100%, var(--max)); }
        video.fit { width: min(100%, (100svh - 64px) * var(--ratio)); }
        .stage img, .stage a:has(img), video { border-radius: 0; box-shadow: none; }
        audio { width: calc(100% - 32px); }
      }
      @media (forced-colors: active) {
        :focus-visible { outline-color: Highlight; }
        .button, .facts, .code-scroll { border: 1px solid CanvasText; }
      }
    `;

export async function renderPreview(
  service: FileService,
  file: StoredFile,
  unfurlHead = "",
  preparedPreview?: PreviewExtraction,
  allowDerivation = true,
): Promise<string> {
  const rawUrl = `/raw/${encodeURIComponent(file.id)}`;
  const displayName = sanitizePublicText(file.name, 300) || "Untitled file";
  const escapedName = escapeHtml(displayName);
  const view = await viewOf(
    service,
    file,
    rawUrl,
    escapedName,
    preparedPreview,
    allowDerivation,
  );
  // With nothing to show, the name and Download move to the middle of the page.
  const bar =
    view.layout === "card"
      ? detailsControl(file, view)
      : `<div class="file">
        <h1 class="file-title" dir="auto" title="${escapedName}">${shortenedName(displayName)}</h1>
        <span class="file-size">${formatSize(file.size)}</span>
      </div>
      ${detailsControl(file, view)}
      ${downloadButton(rawUrl, escapedName)}`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="${file.visibility === "public" ? "index,follow,max-image-preview:large" : "noindex,nofollow,noarchive"}">
    ${unfurlHead}
    <title>${escapedName}</title>
    <style>${STYLES}</style>
  </head>
  <body class="${view.layout}">
    <header class="bar">
      ${bar}
    </header>
    <main>${view.body}</main>
  </body>
</html>`;
}
