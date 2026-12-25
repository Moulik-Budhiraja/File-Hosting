import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  chromium,
  webkit,
  type Browser,
  type BrowserType,
  type Page,
} from "playwright-core";

import type { FileService } from "./service";
import type { StoredFile } from "./types";
import { PREVIEW_CONTENT_SECURITY_POLICY, renderPreview } from "./preview";

const widths = [320, 375, 390, 430, 768, 1280] as const;
const webkitInstalled = existsSync(webkit.executablePath());
interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
  clientWidth: number;
  scrollWidth: number;
}
interface ResponsiveMetrics {
  viewportWidth: number;
  rootScrollWidth: number;
  rootClientWidth: number;
  shellRect: Bounds;
  image: Bounds & { naturalWidth: number; naturalHeight: number };
  action: Bounds;
  metadata: Bounds;
  title: Bounds;
  sha: Bounds & { overflowWrap: string; wordBreak: string; whiteSpace: string };
}
const browsers: Array<{ name: string; browser: Browser }> = [];
let temporaryRoot = "";

async function bounded<T>(
  label: string,
  operation: Promise<T>,
  timeoutMs = 30_000,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} exceeded ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function pdf(
  width: number,
  height: number,
  title: string,
): Promise<Buffer> {
  const document = await PDFDocument.create();
  const page = document.addPage([width, height]);
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText(title, { x: 36, y: height - 64, size: 26, font });
  page.drawText("Responsive first-page fixture", {
    x: 36,
    y: height - 104,
    size: 15,
    font,
  });
  return Buffer.from(await document.save({ useObjectStreams: false }));
}

async function htmlFor(orientation: "portrait" | "landscape"): Promise<string> {
  const bytes =
    orientation === "portrait"
      ? await pdf(612, 792, "Portrait PDF")
      : await pdf(792, 500, "Landscape PDF");
  const objectPath = path.join(temporaryRoot, `${orientation}.pdf`);
  await writeFile(objectPath, bytes);
  const file: StoredFile = {
    id: orientation === "portrait" ? "PdfP001" : "PdfL001",
    name: `${"研究-long-name-".repeat(20)}${orientation}.pdf`,
    size: bytes.length,
    mimeType: "application/pdf",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    visibility: "public",
    ownerId: null,
    storageKey: `${orientation}.pdf`,
    archive: null,
    createdAt: "2026-08-03T00:00:00.000Z",
    updatedAt: "2026-08-03T00:00:00.000Z",
    tags: ["Unicode-研究", "x".repeat(160)],
  };
  const service = {
    storagePath: () => objectPath,
    getDerivative: async () => null,
  } as unknown as FileService;
  return renderPreview(service, file);
}

async function markdownPage(): Promise<string> {
  const cells = (text: string) => `| ${Array(7).fill(text).join(" | ")} |`;
  const contents = [
    "# A page with everything that likes to overflow",
    [cells("column heading"), cells("---"), cells("1,204,331 requests")].join(
      "\n",
    ),
    `\`\`\`\n${"docker run --rm -it ".repeat(20)}\n\`\`\``,
    "```\none\ntwo\nthree\n```",
    `\`${"inline".repeat(60)}\``,
    "https://example.test/".padEnd(400, "x"),
    "unbroken".repeat(80),
    `- [ ] ${"a task long enough to wrap ".repeat(12)}\n  1. nested\n     - deeper`,
  ].join("\n\n");
  const objectPath = path.join(temporaryRoot, "page.md");
  await writeFile(objectPath, contents);
  return renderPreview(
    { storagePath: () => objectPath } as unknown as FileService,
    {
      id: "MdPg001",
      name: `${"customer-onboarding-".repeat(8)}final.md`,
      size: Buffer.byteLength(contents),
      mimeType: "text/markdown",
      sha256: createHash("sha256").update(contents).digest("hex"),
      visibility: "public",
      ownerId: null,
      storageKey: "page.md",
      archive: null,
      createdAt: "2026-08-03T00:00:00.000Z",
      updatedAt: "2026-08-03T00:00:00.000Z",
      tags: [],
    },
  );
}

function installedExecutable(type: BrowserType): string | null {
  const managed = type.executablePath();
  if (existsSync(managed)) return managed;
  if (type === chromium) {
    const systemCandidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    ];
    return systemCandidates.find(existsSync) ?? null;
  }
  return null;
}

async function launch(name: string, type: BrowserType): Promise<void> {
  const executablePath = installedExecutable(type);
  if (!executablePath) return;
  browsers.push({
    name,
    browser: await type.launch({
      headless: true,
      executablePath,
      timeout: 30_000,
    }),
  });
}

before(async () => {
  temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "pdf-responsive-"));
  try {
    await launch("chromium", chromium);
    await launch("webkit", webkit);
    assert(
      browsers.some(({ name }) => name === "chromium"),
      "Chromium is required",
    );
    if (webkitInstalled)
      assert(
        browsers.some(({ name }) => name === "webkit"),
        "WebKit must run when installed",
      );
  } catch (error) {
    await Promise.allSettled(
      browsers.map(({ browser, name }) =>
        bounded(`${name} browser cleanup`, browser.close()),
      ),
    );
    browsers.length = 0;
    throw error;
  }
});

after(async () => {
  const closeResults = await Promise.allSettled(
    browsers.map(({ browser, name }) =>
      bounded(`${name} browser cleanup`, browser.close()),
    ),
  );
  if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true });
  const closeFailures = closeResults.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (closeFailures.length > 0)
    throw new AggregateError(
      closeFailures.map(({ reason }) =>
        reason instanceof Error ? reason : new Error("browser close failed"),
      ),
      "failed to close responsive PDF browsers",
    );
});

async function loadPreview(
  page: Page,
  html: string,
  label: string,
): Promise<ResponsiveMetrics> {
  const cspHtml = html.replace(
    "<head>",
    `<head><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CONTENT_SECURITY_POLICY}">`,
  );
  try {
    // WebKit's setContent lifecycle waits on an unrelated fixed delay in the
    // macOS test runtime. Write the same document directly, then gate on the
    // product-owned image state rather than a generic page lifecycle event.
    return await bounded(
      `${label}: document write and preview readiness`,
      page.evaluate(async (documentHtml) => {
        document.open();
        document.write(documentHtml);
        document.close();
        const image =
          document.querySelector<HTMLImageElement>(".pdf-page-preview");
        if (!image) throw new Error("missing fitted PDF first-page image");
        if (!(
          image.complete &&
          image.naturalWidth > 1 &&
          image.naturalHeight > 1
        ))
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error("PDF preview image did not become ready")),
              25_000,
            );
            image.addEventListener(
              "load",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
            image.addEventListener(
              "error",
              () => {
                clearTimeout(timer);
                reject(new Error("PDF preview image failed to load"));
              },
              { once: true },
            );
          });
        const root = document.documentElement;
        const viewportWidth = window.visualViewport?.width ?? root.clientWidth;
        document.querySelector("details")!.open = true;
        const selectors = [
          "main > .fit",
          ".raw-action",
          ".facts",
          ".file-title",
          ".facts dd:last-child",
        ];
        const rectangles = Object.fromEntries(
          selectors.map((selector) => {
            const element = document.querySelector(selector);
            if (!element) throw new Error(`missing ${selector}`);
            const rect = element.getBoundingClientRect();
            return [
              selector,
              {
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
                width: rect.width,
                height: rect.height,
                clientWidth: element.clientWidth,
                scrollWidth: element.scrollWidth,
              },
            ];
          }),
        );
        const imageRect = image.getBoundingClientRect();
        const sha = document.querySelector(".facts dd:last-child")!;
        if (sha.previousElementSibling?.textContent !== "SHA-256")
          throw new Error("missing SHA-256 in the details");
        const shaStyle = getComputedStyle(sha);
        return {
          viewportWidth,
          rootScrollWidth: root.scrollWidth,
          rootClientWidth: root.clientWidth,
          shellRect: rectangles["main > .fit"] as Bounds,
          image: {
            left: imageRect.left,
            right: imageRect.right,
            top: imageRect.top,
            bottom: imageRect.bottom,
            width: imageRect.width,
            height: imageRect.height,
            clientWidth: image.clientWidth,
            scrollWidth: image.scrollWidth,
            naturalWidth: image.naturalWidth,
            naturalHeight: image.naturalHeight,
          },
          action: rectangles[".raw-action"] as Bounds,
          metadata: rectangles[".facts"] as Bounds,
          title: rectangles[".file-title"] as Bounds,
          sha: {
            ...(rectangles[".facts dd:last-child"] as Bounds),
            overflowWrap: shaStyle.overflowWrap,
            wordBreak: shaStyle.wordBreak,
            whiteSpace: shaStyle.whiteSpace,
          },
        } satisfies ResponsiveMetrics;
      }, cspHtml),
    );
  } catch (error) {
    throw new Error(`failed to load intended PDF preview state (${label})`, {
      cause: error,
    });
  }
}

function assertResponsive(
  metrics: ResponsiveMetrics,
  width: number,
  label: string,
): void {
  try {
    const inside = (rect: { left: number; right: number }) =>
      rect.left >= -0.5 && rect.right <= metrics.viewportWidth + 0.5;
    assert(metrics.rootScrollWidth <= metrics.viewportWidth + 0.5);
    assert(metrics.rootScrollWidth <= metrics.rootClientWidth + 0.5);
    assert(inside(metrics.shellRect));
    assert(inside(metrics.image));
    assert(inside(metrics.action));
    assert(inside(metrics.metadata));
    assert(inside(metrics.title));
    assert(inside(metrics.sha));
    assert(metrics.image.left >= metrics.shellRect.left - 0.5);
    assert(metrics.image.right <= metrics.shellRect.right + 0.5);
    assert(metrics.image.naturalWidth > 1 && metrics.image.naturalHeight > 1);
    const naturalRatio =
      metrics.image.naturalWidth / metrics.image.naturalHeight;
    const cssRatio = metrics.image.width / metrics.image.height;
    assert(Math.abs(naturalRatio - cssRatio) < 0.02);
    // Full tap size on phones and tablets, the console's own size with a mouse.
    assert(metrics.action.height >= (width <= 768 ? 44 : 38));
    assert.equal(metrics.sha.overflowWrap, "anywhere");
    assert.notEqual(metrics.sha.whiteSpace, "nowrap");
    assert(metrics.sha.scrollWidth <= metrics.sha.clientWidth + 1);
  } catch (error) {
    throw new Error(`responsive PDF assertion failed (${label}, ${width}px)`, {
      cause: error,
    });
  }
}

describe("responsive PDF share page", () => {
  it("runs Chromium coverage", () => {
    assert(browsers.some(({ name }) => name === "chromium"));
  });

  it(
    "runs WebKit coverage when the engine is installed",
    { skip: !webkitInstalled },
    () => {
      assert(browsers.some(({ name }) => name === "webkit"));
    },
  );

  it("fits portrait and landscape first pages with all details at every supported width", async () => {
    const pages = [
      { orientation: "portrait", html: await htmlFor("portrait") },
      { orientation: "landscape", html: await htmlFor("landscape") },
    ] as const;
    for (const { name, browser } of browsers) {
      const cases = pages.flatMap(({ orientation, html }) =>
        widths.map((width) => ({ orientation, html, width })),
      );
      for (let start = 0; start < cases.length; start += 3) {
        await Promise.all(
          cases
            .slice(start, start + 3)
            .map(async ({ orientation, html, width }) => {
              const label = `${name}/${orientation}/${width}px`;
              const page = await bounded(
                `${label}: page creation`,
                browser.newPage({
                  viewport: { width, height: 900 },
                  deviceScaleFactor: 2,
                  isMobile: width <= 430,
                }),
              );
              page.setDefaultTimeout(30_000);
              try {
                const metrics = await loadPreview(page, html, label);
                assertResponsive(metrics, width, label);
              } finally {
                await bounded(`${label}: page cleanup`, page.close());
              }
            }),
        );
      }
    }
  });

  it("rejects fixed-width PDF and unbreakable-hash mutants in every available engine", async () => {
    const html = await htmlFor("portrait");
    const fixedWidth = html.replace(
      "</style>",
      ".pdf-page-preview{width:800px!important;max-width:none!important}</style>",
    );
    const unbreakableHash = html.replace(
      "</style>",
      "dd{white-space:nowrap!important;overflow-wrap:normal!important}</style>",
    );
    for (const { name, browser } of browsers) {
      for (const { mutant, width, html: mutantHtml } of [
        { mutant: "fixed-width", width: 390, html: fixedWidth },
        { mutant: "unbreakable-hash", width: 320, html: unbreakableHash },
      ] as const) {
        const label = `${name}/${mutant}-mutant`;
        const page = await bounded(
          `${label}: page creation`,
          browser.newPage({
            viewport: { width, height: 900 },
            deviceScaleFactor: 2,
            isMobile: true,
          }),
        );
        page.setDefaultTimeout(30_000);
        try {
          const metrics = await loadPreview(page, mutantHtml, label);
          assert.throws(() => assertResponsive(metrics, width, label));
        } finally {
          await bounded(`${label}: page cleanup`, page.close());
        }
      }
    }
  });

  it("keeps wide tables, long code and long names inside the page", async () => {
    const html = await markdownPage();
    for (const { name, browser } of browsers) {
      for (const width of widths) {
        const label = `${name}/markdown/${width}px`;
        const page = await bounded(
          `${label}: page creation`,
          browser.newPage({
            viewport: { width, height: 900 },
            isMobile: width <= 430,
          }),
        );
        try {
          const metrics = await bounded(
            `${label}: measure`,
            page.evaluate((documentHtml) => {
              document.open();
              document.write(documentHtml);
              document.close();
              const [root, table, code] = [
                "html",
                ".table-scroll",
                ".code-scroll",
              ].map((selector) => {
                const element = document.querySelector(selector)!;
                return [element.clientWidth, element.scrollWidth] as const;
              });
              const task = document.querySelector(".task-list-item input")!
                .nextSibling as Text;
              const lines = document.createRange();
              // The text starts with the space that follows the checkbox.
              lines.setStart(task, 1);
              lines.setEnd(task, task.length);
              const [first, second] = lines.getClientRects();
              const ending = document.querySelector(".name-end")!;
              const box = ending.getBoundingClientRect();
              const action = document
                .querySelector(".raw-action")!
                .getBoundingClientRect();
              return {
                root: root!,
                table: table!,
                code: code!,
                column: document.querySelector("main")!.clientWidth,
                threeLines:
                  document.querySelectorAll(".code-scroll pre")[1]!
                    .clientHeight,
                taskShift: first!.left - second!.left,
                ending: {
                  left: box.left,
                  right: box.right,
                  bottom: box.bottom,
                },
                action: {
                  left: action.left,
                  top: action.top,
                  bottom: action.bottom,
                },
                screen: innerHeight,
              };
            }, html),
          );
          assert.equal(metrics.root[1], metrics.root[0], label);
          assert.ok(metrics.table[1] > metrics.table[0], label);
          assert.ok(metrics.code[1] > metrics.code[0], label);
          assert.ok(metrics.column <= 728, label);
          assert.equal(metrics.threeLines, 3 * 20 + 2 * 18, label);
          assert.ok(Math.abs(metrics.taskShift) < 2, label);
          assert.ok(metrics.ending.left > 0, label);
          assert.ok(metrics.ending.right < width, label);
          // Beside the name with a mouse, in a row of its own on a phone.
          if (width <= 768) {
            assert.ok(metrics.ending.bottom < metrics.action.top, label);
            assert.ok(metrics.action.bottom <= metrics.screen, label);
          } else {
            assert.ok(metrics.ending.right < metrics.action.left, label);
          }
        } finally {
          await bounded(`${label}: page cleanup`, page.close());
        }
      }
    }
  });

  it("reads out and copies a shortened name in one piece", async () => {
    const html = await markdownPage();
    const name = `${"customer-onboarding-".repeat(8)}final.md`;
    for (const { name: engine, browser } of browsers) {
      const page = await bounded(`${engine}: page creation`, browser.newPage());
      try {
        await page.setContent(html, { waitUntil: "commit" });
        const heading = page.getByRole("heading", { name, exact: true });
        assert.equal(await heading.count(), 1, engine);
        const copied = await heading.evaluate((element) => {
          getSelection()!.selectAllChildren(element);
          return getSelection()!.toString();
        });
        assert.equal(copied.trim(), name, engine);
      } finally {
        await bounded(`${engine}: page cleanup`, page.close());
      }
    }
  });

  it("closes the details with a click anywhere, and never covers Download", async () => {
    const html = await markdownPage();
    for (const { name, browser } of browsers) {
      const page = await bounded(`${name}: page creation`, browser.newPage());
      try {
        await page.setContent(html, { waitUntil: "commit" });
        const facts = page.locator(".facts");
        await page.getByText("Details", { exact: true }).click();
        assert.equal(await facts.isVisible(), true, name);
        const hit = await page.evaluate(() => {
          const box = document
            .querySelector(".raw-action")!
            .getBoundingClientRect();
          return document.elementFromPoint(box.x + 8, box.y + 8)?.className;
        });
        assert.match(hit ?? "", /raw-action/u, name);
        await page.mouse.click(200, 400);
        assert.equal(await facts.isVisible(), false, name);
      } finally {
        await bounded(`${name}: page cleanup`, page.close());
      }
    }
  });
});
