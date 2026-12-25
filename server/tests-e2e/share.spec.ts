import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";
import yazl from "yazl";

import {
  ensureUser,
  fileRecord,
  seedLibrary,
  signInContext,
  type SeededFile,
} from "./helpers";

// What someone sees who was sent a link. No account, no script, no fonts or
// pictures from anywhere else.

async function zipOf(names: string[]): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  for (const name of names) zip.addBuffer(Buffer.from(name), name);
  zip.end();
  const parts: Buffer[] = [];
  for await (const part of zip.outputStream) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

let ids: Record<string, string>;
let bearer: string;

test.beforeAll(async ({ baseURL }) => {
  const picture = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: "#2f8f6b" },
  })
    .png()
    .toBuffer();
  const files: SeededFile[] = [
    { name: "shared-photo.png", content: picture, type: "image/png" },
    { name: "shared-notes.txt", content: "Line one\n<b>not bold</b>" },
    {
      name: "shared-readme.md",
      type: "text/markdown",
      content:
        "# Shared heading\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>window.ran = true</script>\n\n![remote](https://example.com/x.png)\n\n[bad](javascript:alert(1))\n",
    },
    {
      name: "shared-bundle.zip",
      type: "application/zip",
      content: await zipOf(["docs/guide.txt", "readme.txt"]),
    },
    {
      name: "shared-members.txt",
      content: "For members",
      visibility: "protected",
    },
    { name: "shared-private.txt", content: "For me", visibility: "private" },
  ];
  const seeded = await seedLibrary(baseURL!, "share-owner", files);
  ids = seeded.ids;
  bearer = seeded.bearer;
});

async function openShared(page: Page, name: string): Promise<void> {
  const outside: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.hostname !== "127.0.0.1")
      outside.push(request.url());
  });
  await page.goto(`/${ids[name]}`);
  await page.waitForLoadState("networkidle");
  expect(outside).toEqual([]);
  await expect(page).toHaveTitle(name);
  await expect(page.locator("script")).toHaveCount(0);
}

test("a shared picture fills the page, with its name, facts and Download", async ({
  page,
  baseURL,
}) => {
  await openShared(page, "shared-photo.png");
  const image = page.getByRole("img", { name: "shared-photo.png" });
  await expect(image).toBeVisible();
  const { ratio, natural } = await image.evaluate(
    async (element: HTMLImageElement) => {
      await element.decode();
      const box = element.getBoundingClientRect();
      return { ratio: box.width / box.height, natural: element.naturalWidth };
    },
  );
  expect(natural).toBeGreaterThan(0);
  expect(ratio).toBeCloseTo(1.5, 1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveAttribute(
    "title",
    "shared-photo.png",
  );
  await expect(page.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    `/raw/${ids["shared-photo.png"]}`,
  );

  // Details open without a script.
  const record = await fileRecord(baseURL!, ids["shared-photo.png"]!);
  await expect(page.getByText(record!.sha256)).toBeHidden();
  await page.getByText("Details", { exact: true }).click();
  await expect(page.getByText(record!.sha256)).toBeVisible();
  await expect(page.getByText("1200 × 800")).toBeVisible();
});

test("shared text and documents are shown, never run", async ({ page }) => {
  await openShared(page, "shared-notes.txt");
  await expect(page.getByText("<b>not bold</b>")).toBeVisible();

  await openShared(page, "shared-readme.md");
  await expect(
    page.getByRole("heading", { name: "Shared heading" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "2" })).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { ran?: boolean }).ran),
  ).toBeUndefined();
  await expect(page.locator('a[href^="javascript"]')).toHaveCount(0);
  await expect(page.getByText("Image omitted: remote")).toBeVisible();
});

test("a shared archive says what it is and what is inside", async ({
  page,
}) => {
  await openShared(page, "shared-bundle.zip");
  await expect(
    page.getByRole("heading", { name: "shared-bundle.zip" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Download" })).toBeVisible();
  // The list is made in the background after the upload.
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("guide.txt", { exact: true })).toBeVisible({
      timeout: 500,
    });
  }).toPass({ timeout: 25_000 });
  await expect(page.getByText("readme.txt", { exact: true })).toBeVisible();
});

test("files for members and private files open only for those they are for", async ({
  browser,
  page,
  baseURL,
}) => {
  const missing = "This link doesn't exist or you don't have access.";
  for (const name of ["shared-members.txt", "shared-private.txt"]) {
    await page.goto(`/${ids[name]}`);
    await expect(page.getByRole("heading", { name: missing })).toBeVisible();
    await expect(page.getByText(name)).toHaveCount(0);
  }

  const other = await ensureUser(baseURL!, "share-other", "member");
  const context = await browser.newContext({ baseURL });
  await signInContext(context, baseURL!, other.username, other.password);
  const theirs = await context.newPage();
  await theirs.goto(`/${ids["shared-members.txt"]}`);
  await expect(theirs.getByText("For members")).toBeVisible();
  await theirs.goto(`/${ids["shared-private.txt"]}`);
  await expect(theirs.getByRole("heading", { name: missing })).toBeVisible();
  await context.close();

  const mine = await browser.newContext({
    baseURL,
    extraHTTPHeaders: { authorization: `Bearer ${bearer}` },
  });
  const own = await mine.newPage();
  await own.goto(`/${ids["shared-private.txt"]}`);
  await expect(own.getByText("For me")).toBeVisible();
  await mine.close();
});

test("a missing link looks the same as a refused one and takes as long", async ({
  request,
}) => {
  const time = async (path: string) => {
    const runs: number[] = [];
    let body = "";
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      const response = await request.get(path);
      body = await response.text();
      runs.push(performance.now() - started);
    }
    return { body, middle: runs.sort((a, b) => a - b)[2]! };
  };
  const refused = await time(`/${ids["shared-private.txt"]}`);
  const missing = await time("/zzzzzz8");
  expect(missing.body).toBe(refused.body);
  expect(Math.abs(missing.middle - refused.middle)).toBeLessThan(75);
});
