import { expect, test, type Locator } from "@playwright/test";

import {
  accountLink,
  expectNoSidewaysScroll,
  fileItem,
  fileItems,
  fileLink,
  fileRecord,
  librarySearch,
  mainLink,
  seedLibrary,
  signInContext,
  viewer,
  type SeededUser,
} from "./helpers";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

let owner: SeededUser;
let ids: Record<string, string>;

test.beforeAll(async ({ baseURL }) => {
  const seeded = await seedLibrary(baseURL!, "phone-owner", [
    { name: "pocket-1.txt", content: "First page", tags: ["Pocket"] },
    { name: "pocket-2.txt", content: "Second page", tags: ["Pocket"] },
    { name: "pocket-3.txt", content: "Third page" },
  ]);
  owner = seeded.user;
  ids = seeded.ids;
});

test.beforeEach(async ({ context, page, baseURL }) => {
  await signInContext(context, baseURL!, owner.username, owner.password);
  await page.goto("/files");
  await expect(fileItem(page, "pocket-1.txt")).toBeVisible();
});

async function swipe(target: Locator, across: number): Promise<void> {
  const point = (clientX: number) => [{ identifier: 0, clientX, clientY: 300 }];
  const from = across < 0 ? 300 : 80;
  const start = point(from);
  await target.dispatchEvent("touchstart", {
    touches: start,
    changedTouches: start,
    targetTouches: start,
  });
  await target.dispatchEvent("touchend", {
    touches: [],
    changedTouches: point(from + across),
    targetTouches: [],
  });
}

test("tags and settings are one tap away", async ({ page }) => {
  const title = page.getByRole("heading", { level: 1 });
  await mainLink(page, "Tags").tap();
  await expect(title).toHaveText("Tags");
  await expectNoSidewaysScroll(page, "the tags");
  await page.getByRole("link", { name: "Pocket, 2 files" }).tap();
  await expect(title).toHaveText("Pocket");
  await expect(fileItems(page)).toHaveCount(2);

  await accountLink(page).tap();
  await expect(title).toHaveText("Account");
  const settings = page.getByRole("navigation", { name: "Settings" });
  await expect(settings).toBeInViewport();
  await settings.getByRole("link", { name: "API keys" }).tap();
  await expect(title).toHaveText("API keys");
  // Back to the tag that was open.
  await mainLink(page, "Files").tap();
  await expect(title).toHaveText("Pocket");
});

test("a tap anywhere on a tile opens the file", async ({ page }) => {
  const box = (await fileItem(page, "pocket-3.txt").boundingBox())!;
  for (const [label, across, down] of [
    ["top left", 0.14, 0.14],
    ["top right", 0.86, 0.14],
    ["middle", 0.5, 0.4],
    ["bottom left of the picture", 0.14, 0.6],
    ["bottom right of the picture", 0.86, 0.6],
    ["name", 0.3, 0.92],
  ] as const) {
    await page.touchscreen.tap(
      box.x + box.width * across,
      box.y + box.height * down,
    );
    await expect
      .soft(viewer(page, "pocket-3.txt"), label)
      .toBeVisible({ timeout: 1_500 });
    await page.goto("/files");
    await expect(fileItem(page, "pocket-3.txt")).toBeVisible();
  }
});

test("choosing files turns taps into picks until it is closed", async ({
  page,
  baseURL,
}) => {
  await page.getByRole("button", { name: "View and filter" }).tap();
  await page.getByRole("button", { name: "Select files" }).tap();
  await fileLink(page, "pocket-1.txt").tap();
  await fileLink(page, "pocket-2.txt").tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const bar = page.getByRole("toolbar", { name: "Selected files" });
  await expect(bar.getByRole("status")).toHaveText("2 files selected");
  await expect(bar).toBeInViewport({ ratio: 1 });
  for (const button of await bar.getByRole("button").all()) {
    if (!(await button.isVisible())) continue;
    const box = (await button.boundingBox())!;
    expect(box.height, await button.innerText()).toBeGreaterThanOrEqual(44);
    expect(box.width, await button.innerText()).toBeGreaterThanOrEqual(44);
  }
  await expectNoSidewaysScroll(page, "the selection bar");

  await bar.getByRole("button", { name: "Access" }).tap();
  await page.getByRole("menuitemradio", { name: "Anyone signed in" }).tap();
  await expect
    .poll(async () => {
      const records = await Promise.all(
        ["pocket-1.txt", "pocket-2.txt", "pocket-3.txt"].map((name) =>
          fileRecord(baseURL!, ids[name]!),
        ),
      );
      return records.map((file) => file?.visibility);
    })
    .toEqual(["protected", "protected", "public"]);

  await bar.getByRole("button", { name: "Clear selection" }).tap();
  await expect(bar).toHaveCount(0);
  await fileLink(page, "pocket-1.txt").tap();
  await expect(viewer(page, "pocket-1.txt")).toBeVisible();
});

test("an opened file fills the screen, swipes to its neighbours and closes with Back", async ({
  page,
}) => {
  await fileLink(page, "pocket-2.txt").tap();
  await expect(viewer(page, "pocket-2.txt")).toBeVisible();
  const box = (await viewer(page, "pocket-2.txt").boundingBox())!;
  expect(box).toEqual({ x: 0, y: 0, width: 390, height: 844 });
  await expectNoSidewaysScroll(page, "the opened file");
  for (const name of ["Close", "More", "Copy link"]) {
    const button = (await page
      .getByRole("dialog")
      .getByRole("button", { name, exact: true })
      .boundingBox())!;
    expect(button.height, name).toBeGreaterThanOrEqual(44);
    expect(button.width, name).toBeGreaterThanOrEqual(44);
  }

  await swipe(page.getByText("Second page"), -200);
  await expect(viewer(page, "pocket-1.txt")).toBeVisible();
  await swipe(page.getByText("First page"), -200);
  await expect(viewer(page, "pocket-1.txt")).toBeVisible();
  await swipe(page.getByText("First page"), 200);
  await expect(viewer(page, "pocket-2.txt")).toBeVisible();
  // A short or slanted touch is not a swipe.
  await swipe(page.getByText("Second page"), 30);
  await expect(viewer(page, "pocket-2.txt")).toBeVisible();

  await page.getByRole("button", { name: "More" }).tap();
  const menu = page.getByRole("menu", { name: "pocket-2.txt" });
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole("menuitem", { name: "Delete" })).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/files$/u);
  await expect(fileItem(page, "pocket-2.txt")).toBeInViewport();
});

test("a tap beside a sheet closes it, and touches nothing under it", async ({
  page,
}) => {
  const panel = page.getByRole("dialog", { name: "View and filter" });
  await page.getByRole("button", { name: "View and filter" }).tap();
  await expect(panel).toBeInViewport();
  const tile = (await fileItem(page, "pocket-1.txt").boundingBox())!;
  const beside = [tile.x + tile.width / 2, tile.y + tile.height / 2] as const;
  await page.touchscreen.tap(...beside);
  await expect(panel).toHaveCount(0);
  await expect(page).toHaveURL(/\/files$/u);

  await fileLink(page, "pocket-1.txt").tap();
  await expect(viewer(page, "pocket-1.txt")).toBeVisible();
  const facts = page.getByRole("region", { name: "File details" });
  await page.getByRole("button", { name: "Details" }).tap();
  await expect(facts).toBeInViewport();
  await page.touchscreen.tap(195, 90);
  await expect(facts).toHaveCount(0);
  await page.getByRole("button", { name: "Details" }).tap();
  await page.getByRole("button", { name: "Close details" }).tap();
  await expect(facts).toHaveCount(0);
  await expect(viewer(page, "pocket-1.txt")).toBeVisible();
});

test("held sideways, an open file gets the height there is", async ({
  page,
}) => {
  await fileLink(page, "pocket-1.txt").tap();
  for (const [width, height, least] of [
    [734, 343, 0.7],
    [844, 390, 0.7],
    [320, 256, 0.45],
  ] as const) {
    await page.setViewportSize({ width, height });
    const label = `${width}x${height}`;
    const text = (await page.getByText("First page").boundingBox())!;
    const stage = (await page.locator(".stage").boundingBox())!;
    expect(stage.height / height, label).toBeGreaterThan(least);
    expect(text.y, label).toBeLessThan(height);
    for (const name of ["Close", "Details", "More", "Copy link"])
      await expect(
        page.getByRole("dialog").getByRole("button", { name, exact: true }),
        `${name} at ${label}`,
      ).toBeInViewport({ ratio: 1 });
  }
});

test("a search can be narrowed without leaving it", async ({ page }) => {
  await page.getByRole("button", { name: "Search", exact: true }).tap();
  await librarySearch(page).fill("pocket");
  await page.getByRole("button", { name: "View and filter" }).tap();
  await page
    .getByRole("radiogroup", { name: "Kind" })
    .getByRole("radio", { name: "Videos" })
    .tap();
  await page.touchscreen.tap(195, 60);
  await expect(page).toHaveURL(/q=pocket&kind=video$/u);
  await expect(page.getByText("No files match")).toBeVisible();
});

test("search and upload are one tap away", async ({ page }) => {
  await expect(librarySearch(page)).toBeHidden();
  await page.getByRole("button", { name: "Search", exact: true }).tap();
  await expect(librarySearch(page)).toBeFocused();
  // Anything smaller makes a phone zoom in on the field.
  expect(
    await librarySearch(page).evaluate((element) =>
      parseFloat(getComputedStyle(element).fontSize),
    ),
  ).toBeGreaterThanOrEqual(16);
  await librarySearch(page).fill("pocket-3");
  await expect(fileItems(page)).toHaveCount(1);
  await expectNoSidewaysScroll(page, "the open search");
  await page.getByRole("button", { name: "Clear search" }).tap();
  await expect(fileItems(page)).toHaveCount(3);
  await page.getByRole("button", { name: "Close search" }).tap();
  await expect(librarySearch(page)).toBeHidden();

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).tap();
  await (
    await chooser
  ).setFiles({
    name: "a-photo-with-a-name-far-longer-than-the-screen-is-wide.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("from a phone"),
  });
  const sheet = page.getByRole("dialog", { name: "Upload 1 file" });
  await expect(sheet).toBeInViewport({ ratio: 1 });
  await expectNoSidewaysScroll(page, "the upload sheet");
  // Letters are wider on some phones, and some phones are narrower.
  await sheet.getByLabel(/^Name for /u).evaluate((field) => {
    (field as HTMLInputElement).size = 60;
  });
  for (const width of [320, 360, 375, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect((await sheet.boundingBox())!.width).toBe(width);
    await expectNoSidewaysScroll(page, `the upload sheet at ${width}`);
  }
  await sheet.getByRole("button", { name: "Cancel" }).tap();
  await expect(sheet).toHaveCount(0);
});
