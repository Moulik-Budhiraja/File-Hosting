import { expect, test, type Page } from "@playwright/test";

import {
  fileLink,
  librarySearch,
  mainLink,
  seedLibrary,
  selected,
  signInContext,
  uploadFile,
  viewer,
  type SeededUser,
} from "./helpers";

// A long library must not lose the reader's place. All of this is about what
// the browser itself does with the scroll position, so it needs a real one.

const names = Array.from(
  { length: 90 },
  (_, index) => `place-${String(index).padStart(2, "0")}.txt`,
);

let owner: SeededUser;
let bearer: string;

test.beforeAll(async ({ baseURL }) => {
  ({ user: owner, bearer } = await seedLibrary(
    baseURL!,
    "place-owner",
    names.map((name) => ({ name, visibility: "private" as const })),
  ));
});

test.beforeEach(async ({ context, page, baseURL }) => {
  await signInContext(context, baseURL!, owner.username, owner.password);
  await context.addCookies([
    { name: "fs_view", value: "list", url: `${baseURL!}/files` },
  ]);
  await page.goto("/files");
  await expect(page.getByText("Uploaded")).toBeVisible();
  // Every file is here, not only those sent with the page.
  await expect(async () => {
    const height = await page.evaluate(
      () => document.documentElement.scrollHeight,
    );
    expect(height).toBeGreaterThan(90 * 60);
  }).toPass();
});

/** The first line under the top bar, and where it is. */
const first = (page: Page) =>
  page.evaluate(() => {
    for (const row of document.querySelectorAll<HTMLElement>("[data-id]")) {
      const { top } = row.getBoundingClientRect();
      if (top > 88) return { id: row.dataset.id!, top: Math.round(top) };
    }
    throw new Error("nothing on screen");
  });
const topOf = (page: Page, id: string) =>
  page
    .locator(`[data-id="${id}"]`)
    .evaluate((row) => Math.round(row.getBoundingClientRect().top));
const scrolled = (page: Page) => page.evaluate(() => Math.round(scrollY));

async function scrollTo(page: Page, top: number): Promise<void> {
  // What is there is drawn before the next frame is shown.
  await page.evaluate(
    (to) =>
      new Promise((drawn) => {
        window.scrollTo(0, to);
        requestAnimationFrame(() => requestAnimationFrame(drawn));
      }),
    top,
  );
  expect(await scrolled(page)).toBe(top);
}

test("closing a file leads to the one seen last, however far it is", async ({
  page,
}) => {
  await scrollTo(page, 300);
  const { id } = await first(page);
  await page.locator(`[data-id="${id}"] a`).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  for (let step = 0; step < 18; step += 1)
    await page.keyboard.press("ArrowRight");
  const last = selected(page)!;
  expect(last).not.toBe(id);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const row = page.locator(`[data-id="${last}"]`);
  // The browser puts back its own position a moment later, if it is let.
  await page.waitForTimeout(500);
  await expect(row).toBeInViewport({ ratio: 1 });
  expect(await topOf(page, last)).toBeGreaterThanOrEqual(64);
  await expect(row.getByRole("link")).toBeFocused();
});

test("files that arrive do not push the page along", async ({
  page,
  baseURL,
}) => {
  await scrollTo(page, 2400);
  const { id, top } = await first(page);
  const before = await scrolled(page);
  await uploadFile(baseURL!, bearer, `late-${Date.now()}.txt`, "private");
  // It looks again when the window is returned to, but not twice in a row.
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => scrolled(page), { timeout: 700 }).toBe(before + 60);
  }).toPass();
  expect(await topOf(page, id)).toBe(top);
});

test("a reload far down comes back to the same files", async ({ page }) => {
  await scrollTo(page, 4200);
  const { id, top } = await first(page);
  await page.reload();
  await expect.poll(() => scrolled(page)).toBe(4200);
  expect(await topOf(page, id)).toBe(top);
});

test("Back undoes a search, and Files leads to the top", async ({ page }) => {
  await scrollTo(page, 1800);
  const { id } = await first(page);
  await page.keyboard.press("/");
  await page.keyboard.type("place-07");
  await expect(fileLink(page, "place-07.txt")).toBeVisible();
  await expect.poll(() => scrolled(page)).toBe(0);
  await page.goBack();
  await expect(librarySearch(page)).toHaveValue("");
  await expect(page).toHaveURL(/\/files$/u);
  await expect(page.locator(`[data-id="${id}"]`)).toBeInViewport();
  await mainLink(page, "Files").click();
  await expect.poll(() => scrolled(page)).toBe(0);
});

test("a double click opens a file once and does nothing more to it", async ({
  page,
}) => {
  await fileLink(page, "place-89.txt").dblclick();
  await expect(viewer(page, "place-89.txt")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(viewer(page, "place-89.txt")).toBeVisible();
});
