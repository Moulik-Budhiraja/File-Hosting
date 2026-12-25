import { expect, test } from "@playwright/test";

import {
  fileItem,
  fileLink,
  librarySearch,
  seedLibrary,
  signInContext,
  viewer,
  type SeededUser,
} from "./helpers";

let searcher: SeededUser;

test.beforeAll(async ({ baseURL }) => {
  const seeded = await seedLibrary(baseURL!, "search-owner", [
    { name: "harbour-plan.md", content: "# Harbour", type: "text/markdown" },
    { name: "crane.log", tags: ["harbour-works"], visibility: "private" },
    { name: "ledger.csv", content: "a,b", type: "text/csv" },
    { name: "ledger-old.csv", content: "a,b", type: "text/csv" },
  ]);
  searcher = seeded.user;
});

test("the / key leads from the library to an opened result without the mouse", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, searcher.username, searcher.password);
  await page.goto("/files");
  await expect(fileItem(page, "ledger.csv")).toBeVisible();

  await page.keyboard.press("/");
  const search = librarySearch(page);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await page.keyboard.type("HARBOUR");

  // Names and tags are both searched, whatever the case.
  await expect(fileItem(page, "ledger.csv")).toHaveCount(0);
  await expect(fileItem(page, "harbour-plan.md")).toBeVisible();
  await expect(fileItem(page, "crane.log")).toBeVisible();
  await expect(page).toHaveURL(/[?&]q=HARBOUR/u);

  await page.keyboard.press("ArrowDown");
  await expect(fileLink(page, "crane.log")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(viewer(page, "crane.log")).toBeVisible();

  // Closing returns to the results, and Escape in the box clears it.
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("HARBOUR");
  await page.keyboard.press("/");
  await page.keyboard.press("Escape");
  await expect(search).toHaveValue("");
  await expect(fileItem(page, "ledger.csv")).toBeVisible();
  await expect(page).toHaveURL(/\/files$/u);
});

test("a / typed into a name stays in the name", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, searcher.username, searcher.password);
  await page.goto("/files");
  await librarySearch(page).fill("a");
  await librarySearch(page).press("/");
  await expect(librarySearch(page)).toHaveValue("a/");
});

test("a pattern matches whole names, and nothing found can be undone in one step", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, searcher.username, searcher.password);
  await page.goto("/files?q=ledger*.csv");
  await expect(fileItem(page, "ledger.csv")).toBeVisible();
  await expect(fileItem(page, "ledger-old.csv")).toBeVisible();
  await expect(fileItem(page, "crane.log")).toHaveCount(0);
  await librarySearch(page).fill("ledger.*");
  await expect(fileItem(page, "ledger-old.csv")).toHaveCount(0);
  await expect(fileItem(page, "ledger.csv")).toBeVisible();

  await page.goto("/files?q=nowhere&visibility=private&kind=other");
  await expect(
    page.getByRole("heading", { name: "No files match" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(fileItem(page, "ledger.csv")).toBeVisible();
  await expect(page).toHaveURL(/\/files$/u);
  await expect(librarySearch(page)).toHaveValue("");
});

test("a slow answer to an earlier search never replaces a newer one", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, searcher.username, searcher.password);
  // As with more files than are ever sent at once.
  await page.route("**/api/library", (route) =>
    route.fulfill({ json: { v: 1, complete: false } }),
  );
  await page.goto("/files?kind=image");
  await expect(
    page.getByRole("heading", { name: "No files match" }),
  ).toBeVisible();

  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let answered = false;
  await page.route("**/api/files?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("q") === "ledger") {
      await held;
      await route.continue();
      answered = true;
      return;
    }
    await route.continue();
  });
  await page.goto("/files");
  const search = librarySearch(page);
  await search.fill("ledger");
  // Files already loaded answer at once, while the server still thinks.
  await expect(fileItem(page, "crane.log")).toHaveCount(0);
  await page.waitForTimeout(200);
  await search.fill("crane");
  await expect(fileItem(page, "crane.log")).toBeVisible();
  await expect(fileItem(page, "ledger.csv")).toHaveCount(0);

  release();
  await expect.poll(() => answered).toBe(true);
  await page.waitForTimeout(300);
  await expect(fileItem(page, "crane.log")).toBeVisible();
  await expect(fileItem(page, "ledger.csv")).toHaveCount(0);
  await expect(search).toHaveValue("crane");
});
