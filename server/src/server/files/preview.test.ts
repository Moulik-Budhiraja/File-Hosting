import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { PDFDocument } from "pdf-lib";

import type { PreviewExtraction } from "./preview-renderers";
import type { FileService } from "./service";
import type { ImageSize, StoredFile } from "./types";
import { readPngDimensions, renderPreview } from "./preview";

const temporaryDirectories: string[] = [];

function storedFile(overrides: Partial<StoredFile> = {}): StoredFile {
  return {
    id: "Ab3dE5g",
    name: "reader.md",
    size: 0,
    mimeType: "text/markdown",
    sha256: "a".repeat(64),
    visibility: "public",
    ownerId: null,
    storageKey: "object",
    archive: null,
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: "2026-08-01T00:00:00.000Z",
    tags: ["docs", "preview"],
    ...overrides,
  };
}

function mainContent(html: string): string {
  return /<main[^>]*>([\s\S]*)<\/main>/u.exec(html)?.[1] ?? "";
}

interface Stored {
  dimensions?: ImageSize;
  small?: ImageSize;
  standard?: ImageSize;
}

async function render(
  contents: string | Buffer,
  overrides: Partial<StoredFile> = {},
  stored: Stored = {},
  preview?: PreviewExtraction,
): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "fs-preview-test-"));
  temporaryDirectories.push(directory);
  const objectPath = path.join(directory, "object");
  await writeFile(objectPath, contents);
  const file = storedFile({
    size: Buffer.byteLength(contents),
    ...overrides,
  });
  const service = {
    storagePath: () => objectPath,
    imageDimensions: async () => stored.dimensions ?? null,
    getDerivative: async (_id: string, profile: "small" | "standard") =>
      stored[profile] ?? null,
  } as unknown as FileService;
  return renderPreview(service, file, "", preview);
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("Markdown preview rendering", () => {
  it("sanitizes and isolates hostile legacy filenames in every HTML sink", async () => {
    const html = await render("plain body", {
      name: "A\u0085B\u2028C\u202Egpj\u202C.bin",
      mimeType: "text/plain",
    });
    assert.match(html, /<title>AB Cgpj\.bin<\/title>/u);
    assert.match(
      html,
      /<h1 class="file-title" dir="auto" title="AB Cgpj\.bin">AB Cgpj\.bin<\/h1>/u,
    );
    assert.doesNotMatch(
      html,
      /[\u0080-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/u,
    );
  });

  it("renders core and GFM document semantics instead of source markers", async () => {
    const html = await render(`# Heading one

A paragraph with *emphasis*, **strength**, ~~removed~~, [safe](https://example.test/path), and <https://example.test/auto>.

Bare https://example.test/bare.

1. ordered
   - nested
   - [x] complete
   - [ ] pending

> quoted

---

| Name | Value |
| --- | ---: |
| alpha | 1 |

Inline \`const answer = 42\`.

\`\`\`ts
const value = "safe";
\`\`\`
`);

    assert.match(html, /<article class="markdown-body"/u);
    assert.match(html, /<h1[^>]*>Heading one<\/h1>/u);
    assert.doesNotMatch(html, /># Heading one</u);
    assert.match(html, /<em>emphasis<\/em>/u);
    assert.match(html, /<strong>strength<\/strong>/u);
    assert.match(html, /<s>removed<\/s>/u);
    assert.match(html, /<ol>/u);
    assert.match(html, /<ul[^>]*>/u);
    assert.match(html, /type="checkbox"[^>]*checked/u);
    assert.match(html, /type="checkbox"[^>]*disabled/u);
    assert.match(html, /<blockquote>/u);
    assert.match(html, /<hr>/u);
    assert.match(html, /<code>const answer = 42<\/code>/u);
    assert.match(html, /<div class="code-scroll"[^>]*tabindex="0"/u);
    assert.match(html, /<div class="table-scroll"[^>]*tabindex="0"/u);
    assert.match(html, /<a href="https:\/\/example\.test\/path"/u);
    assert.match(html, /<a href="https:\/\/example\.test\/bare"/u);
  });

  it("only transforms task markers that start real list items", async () => {
    const html = await render(`# [x] Heading marker

[x] Paragraph marker

- [x] real task

- ordinary item

  [ ] Later paragraph marker

- **[x]** Strong marker
- *[ ]* Emphasis marker
- \`[x]\` Code marker
- # [x] List heading marker
- \`\`\`text
  code block first
  \`\`\`

  [x] After code block marker`);
    const preview = mainContent(html);

    assert.equal((preview.match(/type="checkbox"/gu) ?? []).length, 1);
    assert.match(preview, /<h1>\[x\] Heading marker<\/h1>/u);
    assert.match(preview, /<p>\[x\] Paragraph marker<\/p>/u);
    assert.match(preview, /<p>\[ \] Later paragraph marker<\/p>/u);
    assert.match(preview, /<strong>\[x\]<\/strong> Strong marker/u);
    assert.match(preview, /<em>\[ \]<\/em> Emphasis marker/u);
    assert.match(preview, /<code>\[x\]<\/code> Code marker/u);
    assert.match(preview, /<h1>\[x\] List heading marker<\/h1>/u);
    assert.match(preview, /<p>\[x\] After code block marker<\/p>/u);
  });

  it("never turns hostile raw HTML or event attributes into executable markup", async () => {
    const html = await render(`<script>globalThis.pwned = true</script>
<img src=x onerror="globalThis.pwned = true">
<style>body{display:none}</style>
<iframe srcdoc="<script>alert(1)</script>"></iframe>
<svg onload="alert(1)"><script>alert(2)</script></svg>
<div id="__proto__">clobber</div>`);

    const preview = mainContent(html);
    assert.doesNotMatch(preview, /<script(?:\s|>)/iu);
    assert.doesNotMatch(preview, /<style(?:\s|>)/iu);
    assert.doesNotMatch(preview, /<iframe(?:\s|>)/iu);
    assert.doesNotMatch(preview, /<svg(?:\s|>)/iu);
    assert.doesNotMatch(preview, /<img(?:\s|>)/iu);
  });

  it("sanitizes dangerous, obfuscated, encoded, and protocol-relative links", async () => {
    const html = await render(`[js](javascript:alert(1))
[data](data:text/html;base64,PHNjcmlwdD4=)
[vb](vbscript:msgbox(1))
[file](file:///etc/passwd)
[network](//tracking.example/pixel)
[entities](java&#x73;cript:alert(1))
[controls](java%0ascript:alert(1))
[encoded](%6a%61%76%61%73%63%72%69%70%74:alert(1))
[relative](/docs/readme)
[fragment](#section)
[mail](mailto:reader@example.test)
[https](https://example.test/ok)`);

    for (const value of [
      "javascript:",
      "data:",
      "vbscript:",
      "file:",
      "//tracking.example",
      "java%0ascript:",
      "%6a%61%76%61%73%63%72%69%70%74:",
    ]) {
      assert.doesNotMatch(html, new RegExp(`href=["'][^"']*${value}`, "iu"));
    }
    assert.match(html, /href="\/docs\/readme"/u);
    assert.match(html, /href="#section"/u);
    assert.match(html, /href="mailto:reader@example\.test"/u);
    assert.match(html, /href="https:\/\/example\.test\/ok"/u);
    assert.match(html, /rel="(?:nofollow )?noopener noreferrer"/u);
  });

  it("disables Markdown images so remote and same-origin sources cannot beacon", async () => {
    const html =
      await render(`![remote tracking pixel](https://tracking.example/pixel.gif)
![same origin private object](/raw/Private)`);

    assert.doesNotMatch(html, /<img(?:\s|>)/iu);
    assert.doesNotMatch(html, /src="https:\/\/tracking\.example/u);
    assert.doesNotMatch(html, /src="\/raw\/Private/u);
    assert.match(html, /remote tracking pixel/u);
    assert.match(html, /same origin private object/u);
  });

  it("contains malformed Markdown, deep nesting, and long unbroken strings", async () => {
    const malformed = `${"> ".repeat(80)}deep\n\n[unfinished](https://example.test\n\n\`\`\`js\n${"a".repeat(20_000)}`;
    const html = await render(malformed);

    assert.match(html, /<article class="markdown-body">/u);
    assert.match(html, /<blockquote>/u);
    assert.match(html, /<div class="code-scroll"[^>]*>/u);
    assert.doesNotMatch(html, /<script(?:\s|>)/iu);
  });

  it("renders the same bytes again, and never one document for another", async () => {
    const first = await render("# First");
    assert.equal(await render("# First"), first);
    // Both claim the same digest, so the cache has to go by what it was given.
    const second = await render("# Second");
    assert.match(second, /<h1>Second<\/h1>/u);
    assert.doesNotMatch(second, /First/u);
    for (let index = 0; index < 24; index += 1)
      await render(`# Filler ${index}\n\n${"word ".repeat(50_000)}`);
    assert.equal(await render("# First"), first);
  });

  it("shows the name, size and facts once, and keeps ID, access and tags off the page", async () => {
    const html = await render("# Reader", {
      name: `<reader & "notes">.md`,
      tags: [`<tag>`, "x".repeat(120)],
      sha256: "f".repeat(64),
      visibility: "protected",
      createdAt: "2026-12-22T02:54:00.000Z",
    });
    const body = html.slice(html.indexOf("<body"));

    assert.match(
      body,
      /<h1 class="file-title" dir="auto" title="&lt;reader &amp; &quot;notes&quot;&gt;\.md">/u,
    );
    assert.match(body, /<span class="file-size">8 B<\/span>/u);
    assert.match(
      body,
      /<details class="details">\s*<summary class="button plain">/u,
    );
    assert.match(body, /<dt>Type<\/dt><dd>Markdown<\/dd>/u);
    assert.match(body, /<dt>Size<\/dt><dd>8 B<\/dd>/u);
    assert.match(body, /Dec 22, 2026, 2:54\sAM UTC/u);
    assert.match(body, /<dt>SHA-256<\/dt><dd><span class="hash">f{64}</u);
    assert.doesNotMatch(body, /<dt>Dimensions/u);
    assert.doesNotMatch(body, /tag&gt;|x{120}|protected|public/iu);
    assert.match(
      body,
      /<a class="button raw-action" href="\/raw\/Ab3dE5g" download="&lt;reader &amp; &quot;notes&quot;&gt;\.md">Download<\/a>/u,
    );
    assert.equal((body.match(/>Download</gu) ?? []).length, 1);
    assert.equal(body.split("Ab3dE5g").length - 1, 1);
  });

  it("keeps the ending of a long name in its own part", async () => {
    for (const [name, ending] of [
      [`${"studio-🎬-".repeat(12)}final-v3.png`, "v3.png"],
      [`${"x".repeat(40)}.png`, "xxxxx.png"],
      [`${"x".repeat(30)}👩‍👩‍👧é1234567`, "👩‍👩‍👧é1234567"],
    ] as const) {
      const html = await render("x", { name, mimeType: "text/plain" });
      const heading = /<h1[^>]*title="([^"]+)">(.*?)<\/h1>/u.exec(html)!;
      assert.equal(heading[1], name.normalize("NFC"));
      const [whole, start, end] = [
        ...heading[2]!.matchAll(/<span class="(name-[a-z]+)"[^>]*>([^<]*)</gu),
      ].map(([, part, text]) => ({ part, text }));
      assert.deepEqual(whole, { part: "name-whole", text: heading[1] });
      assert.deepEqual(end, {
        part: "name-end",
        text: ending.normalize("NFC"),
      });
      assert.equal(start!.text! + end!.text!, heading[1]);
      // A phone shows neither the middle nor the title.
      assert.ok(
        html.includes(`<dt>Name</dt><dd><span dir="auto">${heading[1]}<`),
      );
    }
  });

  it("carries no script, web font or outside request", async () => {
    const pages = await Promise.all([
      render("# Reader"),
      render("x", { name: "a.zip", mimeType: "application/zip" }),
      render("x", { name: "a.mp3", mimeType: "audio/mpeg" }),
      render("x", { name: "a.mp4", mimeType: "video/mp4" }),
      render("x", { name: "a.png", mimeType: "image/png" }),
    ]);
    for (const html of pages) {
      assert.doesNotMatch(
        html,
        /<script|<link rel="(?:stylesheet|preload)|@import|@font-face|url\(|https?:\/\//iu,
      );
      assert.doesNotMatch(html, /\son[a-z]+=/iu);
    }
  });

  it("renders the first PDF page inline until a stored copy exists", async () => {
    const document = await PDFDocument.create();
    document.addPage([612, 792]);
    const pdf = Buffer.from(await document.save({ useObjectStreams: false }));
    const overrides = {
      name: `${"long-研究-".repeat(25)}report.pdf`,
      mimeType: "application/pdf",
      sha256: createHash("sha256").update(pdf).digest("hex"),
    };
    const inline = await render(pdf, overrides);
    assert.doesNotMatch(inline, /<(?:iframe|object|embed)\b/iu);
    assert.match(
      inline,
      /href="\/raw\/Ab3dE5g"><img class="pdf-page-preview" src="data:image\/png;base64,/u,
    );
    assert.match(
      inline,
      /<meta name="viewport" content="width=device-width, initial-scale=1">/u,
    );

    for (const visibility of ["public", "protected", "private"] as const) {
      const html = await render(
        pdf,
        { ...overrides, visibility },
        {
          small: { width: 768, height: 993 },
          standard: { width: 928, height: 1200 },
        },
      );
      assert.match(
        html,
        /href="\/raw\/Ab3dE5g"><img class="pdf-page-preview" src="\/raw\/Ab3dE5g\/standard" srcset="\/raw\/Ab3dE5g\/small 768w, \/raw\/Ab3dE5g\/standard 928w" sizes="[^"]+" alt="First page of [^"]+" width="928" height="1200"/u,
      );
      assert.match(html, /href="\/raw\/Ab3dE5g">Open PDF<\/a>/u);
      assert.doesNotMatch(html, /data:image/u);
    }
  });

  it("rejects malformed PNG headers before trusting intrinsic dimensions", () => {
    const fake = Buffer.alloc(24);
    fake.writeUInt32BE(1200, 16);
    fake.writeUInt32BE(630, 20);
    assert.equal(readPngDimensions(fake), null);

    const truncatedIhdr = Buffer.alloc(24);
    Buffer.from("89504e470d0a1a0a", "hex").copy(truncatedIhdr);
    truncatedIhdr.writeUInt32BE(13, 8);
    truncatedIhdr.write("IHDR", 12, "ascii");
    truncatedIhdr.writeUInt32BE(1200, 16);
    truncatedIhdr.writeUInt32BE(630, 20);
    assert.equal(readPngDimensions(truncatedIhdr), null);

    const invalidChunk = Buffer.alloc(33);
    Buffer.from("89504e470d0a1a0a", "hex").copy(invalidChunk);
    invalidChunk.writeUInt32BE(12, 8);
    invalidChunk.write("IHDR", 12, "ascii");
    invalidChunk.writeUInt32BE(1200, 16);
    invalidChunk.writeUInt32BE(630, 20);
    assert.equal(readPngDimensions(invalidChunk), null);

    const badCrc = Buffer.alloc(33);
    Buffer.from("89504e470d0a1a0a", "hex").copy(badCrc);
    badCrc.writeUInt32BE(13, 8);
    badCrc.write("IHDR", 12, "ascii");
    badCrc.writeUInt32BE(1200, 16);
    badCrc.writeUInt32BE(630, 20);
    assert.equal(readPngDimensions(badCrc), null);
  });

  it("keeps PDF metadata and download access when first-page extraction fails", async () => {
    const html = await render(Buffer.from("%PDF-malformed"), {
      name: "still-downloadable.pdf",
      mimeType: "application/pdf",
    });
    assert.match(html, /<h1[^>]*>still-downloadable\.pdf<\/h1>/u);
    assert.match(html, /<p class="file-about">14 B<\/p>/u);
    assert.match(html, /href="\/raw\/Ab3dE5g" download=[^>]+>Download</u);
  });

  it("retains a visible truncation disclosure at the 256 KiB read cap", async () => {
    const html = await render(Buffer.alloc(256 * 1024 + 1, 0x61));

    assert.match(html, /Preview truncated at 256 KiB\./u);
    assert.match(html, /class="truncation-notice" role="status"/u);
    assert.equal(html.includes("a".repeat(256 * 1024 + 1)), false);
  });

  it("preserves non-Markdown text source previews", async () => {
    const html = await render("# not a heading\n<script>no</script>", {
      name: "plain.txt",
      mimeType: "text/plain",
    });

    assert.doesNotMatch(html, /class="markdown-body"/u);
    assert.match(html, /<pre class="text-preview"># not a heading/u);
    assert.match(html, /&lt;script&gt;no&lt;\/script&gt;/u);
  });
});

const PICTURE = {
  dimensions: { width: 2880, height: 1800 },
  small: { width: 768, height: 480 },
  standard: { width: 1920, height: 1200 },
};

function png(animated: boolean): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", Buffer.alloc(13)),
    ...(animated ? [chunk("acTL", Buffer.alloc(8))] : []),
    chunk("IDAT", Buffer.from("acTL")),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function box(type: string, ...parts: Buffer[]): Buffer {
  const data = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length + 8);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, data]);
}

function trackHeader(
  width: number,
  height: number,
  { version = 0, turned = false } = {},
): Buffer {
  const matrix = version === 1 ? 52 : 40;
  const data = Buffer.alloc(matrix + 44);
  data[0] = version;
  data.writeInt32BE(turned ? 0 : 0x10000, matrix);
  data.writeInt32BE(turned ? 0x10000 : 0, matrix + 4);
  data.writeUInt32BE(width * 65_536, matrix + 36);
  data.writeUInt32BE(height * 65_536, matrix + 40);
  return box("trak", box("tkhd", data));
}

function movie(...tracks: Buffer[]): Buffer {
  return Buffer.concat([
    box("ftyp", Buffer.from("isom")),
    box("mdat", Buffer.alloc(5000, 1)),
    box("moov", box("mvhd", Buffer.alloc(100)), ...tracks),
  ]);
}

describe("pictures, videos and other files", () => {
  it("shows stored copies with a size, and links to the original", async () => {
    const html = await render(
      png(false),
      { name: "shot.png", mimeType: "image/png" },
      PICTURE,
    );
    assert.match(
      html,
      /<a class="fit" style="--max:2880px;--ratio:1\.6" href="\/raw\/Ab3dE5g"><img src="\/raw\/Ab3dE5g\/standard" srcset="\/raw\/Ab3dE5g\/small 768w, \/raw\/Ab3dE5g\/standard 1920w" sizes="\(max-width: 768px\) min\(100vw, 2880px, \(100vh - 128px\) \* 1\.6\), min\(100vw - 48px, 2880px, \(100vh - 120px\) \* 1\.6\)" alt="shot\.png" width="2880" height="1800" fetchpriority="high" decoding="async"><\/a>/u,
    );
    assert.match(html, /<dt>Dimensions<\/dt><dd>2880 × 1800<\/dd>/u);
    assert.match(html, /<dt>Type<\/dt><dd>PNG image<\/dd>/u);
  });

  it("offers one source when both stored copies are the same width", async () => {
    const size = { width: 390, height: 844 };
    const html = await render(
      png(false),
      { name: "phone.png", mimeType: "image/png" },
      { dimensions: size, small: size, standard: size },
    );
    assert.match(html, /<img src="\/raw\/Ab3dE5g\/standard" alt=/u);
    assert.doesNotMatch(html, /srcset/u);
  });

  it("keeps the original wherever a stored copy could lose movement", async () => {
    for (const [name, mimeType, contents] of [
      ["loop.gif", "image/gif", Buffer.from("GIF89a")],
      ["loop.webp", "image/webp", Buffer.from("RIFF")],
      ["loop.apng", "image/apng", png(true)],
      ["loop.png", "image/png", png(true)],
    ] as const) {
      const html = await render(contents, { name, mimeType }, PICTURE);
      assert.match(html, /<img src="\/raw\/Ab3dE5g" alt=/u, name);
      assert.match(html, /width="2880" height="1800"/u, name);
      assert.doesNotMatch(html, /srcset|\/standard/u, name);
    }
  });

  it("falls back to the original, or to Download when a browser cannot show it", async () => {
    const plain = await render(
      png(false),
      { name: "new.png", mimeType: "image/png" },
      { dimensions: PICTURE.dimensions },
    );
    assert.match(
      plain,
      /<img src="\/raw\/Ab3dE5g" alt="new\.png" width="2880" height="1800" fetch/u,
    );
    const icon = { name: "site.ico", mimeType: "image/x-icon" };
    assert.match(
      await render("icon", icon),
      /class="unsized" href="\/raw\/Ab3dE5g"><img src="\/raw\/Ab3dE5g" alt="site\.ico" fetch/u,
    );
    for (const contents of ["not a picture", ""]) {
      const damaged = await render(contents, {
        name: "damaged.png",
        mimeType: "image/png",
      });
      assert.doesNotMatch(damaged, /<img/u);
      assert.match(damaged, /<body class="card">/u);
      assert.match(damaged, />Download<\/a>/u);
    }
    const heic = { name: "IMG_1.heic", mimeType: "image/heic" };
    const waiting = await render("heic", heic);
    assert.doesNotMatch(waiting, /<img/u);
    assert.match(waiting, /<p class="file-about">HEIC image, 4 B<\/p>/u);
    const ready = await render("heic", heic, {
      small: PICTURE.small,
      standard: PICTURE.standard,
    });
    assert.match(ready, /srcset="[^"]+" sizes="[^"]+"/u);
  });

  it("lets a page-long screenshot scroll instead of shrinking it", async () => {
    const html = await render(
      png(false),
      { name: "page.png", mimeType: "image/png" },
      { ...PICTURE, dimensions: { width: 1440, height: 9000 } },
    );
    assert.match(html, /class="fit scrolls" style="--max:1000px;/u);
    assert.match(html, /min\(100vw - 48px, 1000px\)"/u);
  });

  it("sizes a video from its own header and only uses a poster of that shape", async () => {
    const video = { name: "clip.mp4", mimeType: "video/mp4" };
    const sound = trackHeader(0, 0);
    const still = (width: number, height: number) => ({
      small: { width, height },
      standard: { width, height },
    });
    const wide = await render(
      movie(sound, trackHeader(1920, 1080)),
      video,
      still(1200, 675),
    );
    assert.match(
      wide,
      /<video class="fit" style="--max:1920px;--ratio:1\.7778" src="\/raw\/Ab3dE5g" poster="\/raw\/Ab3dE5g\/standard" aria-label="clip\.mp4" controls playsinline preload="metadata" width="1920" height="1080"><\/video>/u,
    );
    assert.match(wide, /<dd>1920 × 1080<\/dd>/u);

    for (const version of [0, 1]) {
      const phone = await render(
        movie(trackHeader(1920, 1080, { version, turned: true })),
        video,
        still(1200, 630),
      );
      assert.match(phone, /width="1080" height="1920"/u);
      assert.doesNotMatch(phone, /poster=/u);
    }

    const unknown = await render("not a movie", video);
    assert.match(unknown, /width="1280" height="720"/u);
    assert.doesNotMatch(unknown, /<dt>Dimensions/u);
    const fromStill = await render("not a movie", video, still(630, 1200));
    assert.match(fromStill, /poster="[^"]+"[^>]+width="630" height="1200"/u);
  });

  it("gives audio a player and one Download", async () => {
    const html = await render("ID3", {
      name: "memo.mp3",
      mimeType: "audio/mpeg",
    });
    assert.match(
      html,
      /<audio src="\/raw\/Ab3dE5g" aria-label="memo\.mp3" controls preload="metadata"><\/audio>/u,
    );
    assert.equal((html.match(/>Download</gu) ?? []).length, 1);
  });

  it("lists what a preview found inside an archive, and says when there is more", async () => {
    const archive = (entries: string[]): PreviewExtraction => ({
      family: "archive",
      label: "ZIP",
      title: "a.zip",
      facts: [],
      sourceDigest: "a".repeat(64),
      visual: { kind: "archive", entries },
    });
    const zip = { name: "a.zip", mimeType: "application/zip" };
    const all = await render("PK", zip, {}, archive(["<b>.png", "notes.md"]));
    assert.match(
      all,
      /<h2>Inside<\/h2><ul><li>&lt;b&gt;\.png<\/li><li>notes\.md<\/li><\/ul>/u,
    );
    assert.match(all, /<p class="file-about">2 B<\/p>/u);
    assert.equal((all.match(/>Download</gu) ?? []).length, 1);
    assert.equal((all.match(/<h1/gu) ?? []).length, 1);
    // The type is written out only where the name doesn't say it.
    const unnamed = await render("PK", { ...zip, name: "backup" });
    assert.match(unnamed, /<p class="file-about">ZIP, 2 B<\/p>/u);
    const twelve = Array.from({ length: 12 }, (_, index) => `${index}.png`);
    const full = await render("PK", zip, {}, archive(twelve));
    assert.match(full, /<h2>First 12 files inside<\/h2>/u);
    const large = { ...zip, size: 2 * 1024 * 1024 };
    const partial = await render("PK", large, {}, archive(["a.png", "b.png"]));
    assert.match(partial, /<h2>First 2 files inside<\/h2>/u);
    const single = await render("PK", large, {}, archive(["a.png"]));
    assert.match(single, /<h2>First file inside<\/h2>/u);
    assert.doesNotMatch(await render("PK", zip), /<h2>/u);
  });

  it("names types in plain words", async () => {
    for (const [name, mimeType, expected] of [
      [
        "a.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Word document",
      ],
      ["a.jpg", "image/jpeg", "JPEG image"],
      ["a.wav", "audio/wav", "WAV audio"],
      ["a.webm", "video/webm", "WEBM video"],
      ["a.log", "text/plain", "LOG file"],
      ["a.txt", "text/plain", "Plain text"],
      ["LICENSE", "text/plain", "Plain text"],
      ["a.dmg", "application/x-apple-diskimage", "DMG file"],
      ["blob", "application/octet-stream", "File"],
      ["photo", "image/x-raw", "Image"],
    ] as const) {
      const html = await render("x", { name, mimeType });
      assert.match(html, new RegExp(`<dt>Type</dt><dd>${expected}</dd>`, "u"));
    }
    const folder = await render("x", {
      name: "site.tar.gz",
      mimeType: "application/gzip",
      archive: "tar.gz",
    });
    assert.match(folder, /<p class="file-about">1 B<\/p>/u);
  });

  it("shows an empty text file as a file, not as a blank page", async () => {
    const html = await render("", {
      name: "empty.txt",
      mimeType: "text/plain",
    });
    assert.match(html, /<body class="card">/u);
    assert.match(html, /<p class="file-about">Plain text, 0 B<\/p>/u);
  });
});
