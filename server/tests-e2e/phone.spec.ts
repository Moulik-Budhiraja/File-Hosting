import { expect, test, type Locator, type Page } from "@playwright/test";

import {
  accountLink,
  expectNoSidewaysScroll,
  fileItem,
  fileItems,
  fileLink,
  fileRecord,
  librarySearch,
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

const drawer = (page: Page) => page.getByRole("navigation", { name: "Files" });

test("the drawer lists tags, leads to one and gets out of the way", async ({
  page,
}) => {
  await expect(drawer(page)).toBeHidden();
  await page.getByRole("button", { name: "Menu" }).tap();
  await expect(drawer(page)).toBeInViewport();
  await expectNoSidewaysScroll(page, "the open drawer");
  await drawer(page)
    .getByRole("link", { name: /^Pocket/ })
    .tap();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pocket");
  await expect(drawer(page)).toBeHidden();
  await expect(fileItems(page)).toHaveCount(2);

  // A tap beside it and Escape close it without going anywhere.
  await page.getByRole("button", { name: "Menu" }).tap();
  await expect(drawer(page)).toBeInViewport();
  await page.touchscreen.tap(375, 500);
  await expect(drawer(page)).toBeHidden();
  await page.getByRole("button", { name: "Menu" }).tap();
  await expect(drawer(page)).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(drawer(page)).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pocket");

  // With many tags, a few letters find the one that is wanted.
  await page.getByRole("button", { name: "Menu" }).tap();
  await drawer(page).getByLabel("Find a tag").fill("pock");
  await expect(
    drawer(page).getByRole("link", { name: /^Pocket/ }),
  ).toBeVisible();
  await drawer(page).getByLabel("Find a tag").fill("no such tag");
  await expect(drawer(page).getByRole("link", { name: /^Pocket/ })).toHaveCount(
    0,
  );
  await page.touchscreen.tap(375, 500);
  await expect(drawer(page)).toBeHidden();

  // It also leads to the settings, which have a drawer of their own.
  await page.getByRole("button", { name: "Menu" }).tap();
  await accountLink(page).tap();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Account");
  const settings = page.getByRole("navigation", { name: "Settings" });
  if (!(await settings.isVisible()))
    await page.getByRole("button", { name: "Menu" }).tap();
  await expect(settings).toBeInViewport();
  await settings.getByRole("link", { name: "API keys" }).tap();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("API keys");
  await expect(settings).toBeHidden();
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

test("Select turns taps into picks until Done", async ({ page, baseURL }) => {
  await page.getByRole("button", { name: "Select", exact: true }).tap();
  await fileLink(page, "pocket-1.txt").tap();
  await fileLink(page, "pocket-2.txt").tap();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const bar = page.getByRole("toolbar", { name: "Selected files" });
  await expect(bar.getByRole("status")).toHaveText("2 selected");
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

  await page.getByRole("button", { name: "Done", exact: true }).tap();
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
  await sheet.getByRole("button", { name: "Cancel" }).tap();
  await expect(sheet).toHaveCount(0);
});
