import { expect, test } from "@playwright/test";

import {
  accountLink,
  ADMIN,
  fileItem,
  fileLink,
  librarySearch,
  seedLibrary,
  signInContext,
} from "./helpers";

// The signed-in area is one page. Its sections change without a reload, and
// the address, Back and Forward behave as if they were pages of their own.

test("sections switch in place, with Back and Forward, and links still open in a new tab", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto("/files");
  let documents = 0;
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      documents += 1;
  });
  const title = page.getByRole("heading", { level: 1 });
  const settings = page.getByRole("navigation", { name: "Settings" });

  await accountLink(page).click();
  await expect(title).toHaveText("Account");
  for (const [link, heading, path] of [
    ["API keys", "API keys", "/keys"],
    ["People", "People", "/users"],
    ["Storage", "Storage", "/system"],
  ] as const) {
    await settings.getByRole("link", { name: link }).click();
    await expect(title).toHaveText(heading);
    await expect(page).toHaveURL(new RegExp(`${path}$`, "u"));
    await expect(settings.getByRole("link", { name: link })).toHaveAttribute(
      "aria-current",
      "page",
    );
  }
  await page.goBack();
  await expect(title).toHaveText("People");
  await page.goBack();
  await page.goBack();
  await expect(title).toHaveText("Account");
  await page.goForward();
  await expect(title).toHaveText("API keys");
  await settings.getByRole("link", { name: "Files" }).click();
  await expect(title).toHaveText("All files");
  expect(documents).toBe(0);

  // Once on a busy machine the browser opened no tab at all, so it is asked
  // again. A page that kept the click for itself would never get here.
  await expect(async () => {
    const opened = context.waitForEvent("page", { timeout: 4_000 });
    await accountLink(page).click({ modifiers: ["ControlOrMeta"] });
    await expect((await opened).getByRole("heading", { level: 1 })).toHaveText(
      "Account",
      { timeout: 4_000 },
    );
  }).toPass({ timeout: 20_000 });
  await expect(title).toHaveText("All files");
});

test("the library is where it was left after a visit to settings", async ({
  context,
  page,
  baseURL,
}) => {
  const { user } = await seedLibrary(
    baseURL!,
    "navigation-owner",
    Array.from({ length: 40 }, (_, index) => ({
      name: `place-${String(index).padStart(2, "0")}.txt`,
      visibility: "protected" as const,
      tags: ["Placekeeping"],
    })),
  );
  await signInContext(context, baseURL!, user.username, user.password);
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/files?tag=Placekeeping&kind=other");
  await fileLink(page, "place-03.txt").scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(200);

  await accountLink(page).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Account");
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.goBack();
  await expect(page).toHaveURL(/tag=Placekeeping&kind=other$/u);
  await expect
    .poll(async () =>
      Math.abs((await page.evaluate(() => window.scrollY)) - before),
    )
    .toBeLessThanOrEqual(2);
  await expect(fileItem(page, "place-03.txt")).toBeInViewport();

  await librarySearch(page).fill("place-1");
  await accountLink(page).click();
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Files" })
    .click();
  await expect(librarySearch(page)).toHaveValue("place-1");
  await expect(page.getByRole("checkbox")).toHaveCount(10);
});

test("a button pressed while the page is still starting works, once", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.route("**/_next/static/chunks/**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await route.continue();
  });
  await page.goto("/users", { waitUntil: "commit" });
  await page.getByRole("button", { name: "Add person" }).click();
  const dialog = page.getByRole("dialog");
  // Pressed before anything could answer it.
  await expect(dialog).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(1_000);
  await expect(dialog).toHaveCount(0);
});
