import { expect, test, type Page } from "@playwright/test";

import {
  details,
  fileItem,
  fileLink,
  fileRecord,
  mainLink,
  seedLibrary,
  signInContext,
  viewer,
  type SeededFile,
} from "./helpers";

// Several files at once: picked with the mouse or keyboard, changed together,
// and checked against what the server then holds.

async function openLibrary(
  page: Page,
  baseURL: string,
  username: string,
  files: SeededFile[],
): Promise<Record<string, string>> {
  const { user, ids } = await seedLibrary(baseURL, username, files);
  await signInContext(page.context(), baseURL, user.username, user.password);
  await page.goto("/files");
  await expect(fileItem(page, files[0]!.name)).toBeVisible();
  return ids;
}

const bar = (page: Page) =>
  page.getByRole("toolbar", { name: "Selected files" });

async function pick(page: Page, name: string): Promise<void> {
  await fileItem(page, name).hover();
  await page
    .getByRole("checkbox", { name: `Select ${name}`, exact: true })
    .click();
}

test("access and tags change for every selected file and nothing else", async ({
  page,
  baseURL,
}) => {
  const names = ["pick-a.txt", "pick-b.txt", "pick-c.txt", "pick-d.txt"];
  const ids = await openLibrary(
    page,
    baseURL!,
    "select-owner",
    names.map((name) => ({ name })),
  );
  const records = () =>
    Promise.all(names.map((name) => fileRecord(baseURL!, ids[name]!)));

  await pick(page, "pick-a.txt");
  await pick(page, "pick-b.txt");
  await pick(page, "pick-c.txt");
  await expect(bar(page).getByRole("status")).toHaveText("3 files selected");

  await bar(page).getByRole("button", { name: "Access" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Anyone with the link" }),
  ).toHaveAttribute("aria-checked", "true");
  await page
    .getByRole("menuitemradio", { name: "Only you and admins" })
    .click();
  await expect
    .poll(async () => (await records()).map((file) => file?.visibility))
    .toEqual(["private", "private", "private", "public"]);

  // A new tag goes on every selected file.
  await bar(page).getByRole("button", { name: "Tags" }).click();
  const tags = page.getByRole("dialog", { name: "3 files" });
  await tags.getByLabel("Find or add a tag").fill("Site Visit");
  await expect(
    tags.getByRole("menuitem", { name: /Create .Site Visit./u }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await records()).map((file) => file?.tags))
    .toEqual([["Site Visit"], ["Site Visit"], ["Site Visit"], []]);
  const chosen = tags.getByRole("menuitemcheckbox", { name: "Site Visit" });
  await expect(chosen).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(tags).toHaveCount(0);

  // The tags know it already, and it leads to those files.
  await bar(page).getByRole("button", { name: "Clear selection" }).click();
  await mainLink(page, "Tags").click();
  await page.getByRole("link", { name: "Site Visit, 3 files" }).click();
  await expect(page.getByRole("checkbox")).toHaveCount(3);
  await expect(bar(page)).toHaveCount(0);

  // Taking the tag off one file takes it out of this view.
  await fileLink(page, "pick-b.txt").click();
  await expect(viewer(page, "pick-b.txt")).toBeVisible();
  await (
    await details(page)
  )
    .getByRole("button", { name: "Remove tag Site Visit" })
    .click();
  await expect
    .poll(async () => (await fileRecord(baseURL!, ids["pick-b.txt"]!))?.tags)
    .toEqual([]);
  await page.keyboard.press("Escape");
  await expect(fileItem(page, "pick-b.txt")).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(2);
});

test("Escape closes the tag menu after a tag was made with the mouse", async ({
  page,
  baseURL,
}) => {
  await openLibrary(page, baseURL!, "select-tag-menu", [
    { name: "to-be-tagged.txt" },
  ]);
  await pick(page, "to-be-tagged.txt");
  await bar(page).getByRole("button", { name: "Tags" }).click();
  const tags = page.getByRole("dialog", { name: "to-be-tagged.txt" });
  await tags.getByLabel("Find or add a tag").fill("By Mouse");
  await tags.getByRole("menuitem", { name: /Create .By Mouse./u }).click();
  await expect(
    tags.getByRole("menuitemcheckbox", { name: "By Mouse" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tags).toHaveCount(0);
});

test("the keyboard and modifier keys select, and Escape lets go", async ({
  context,
  page,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  // Newest first on screen, so key-5 leads.
  const names = Array.from({ length: 5 }, (_, index) => `key-${index + 1}.txt`);
  const ids = await openLibrary(
    page,
    baseURL!,
    "select-keys",
    names.map((name) => ({ name })),
  );
  const status = bar(page).getByRole("status");

  await fileLink(page, "key-5.txt").focus();
  await page.keyboard.press("x");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Space");
  await expect(status).toHaveText("2 files selected");
  await page.keyboard.press("Escape");
  await expect(bar(page)).toHaveCount(0);

  await fileLink(page, "key-5.txt").click({ modifiers: ["ControlOrMeta"] });
  await fileLink(page, "key-3.txt").click({ modifiers: ["Shift"] });
  await expect(status).toHaveText("3 files selected");
  // While files are picked, a click picks instead of opening.
  await fileLink(page, "key-4.txt").click();
  await expect(status).toHaveText("2 files selected");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await bar(page)
    .getByRole("button", { name: "Copy links", exact: true })
    .click();
  await expect(page.getByText("2 links copied")).toBeVisible();
  const links = await page.evaluate(() => navigator.clipboard.readText());
  expect(links.split("\n").sort()).toEqual(
    [ids["key-5.txt"], ids["key-3.txt"]].map((id) => `${baseURL}/${id}`).sort(),
  );

  await page.keyboard.press("ControlOrMeta+a");
  await expect(status).toHaveText("5 files selected");
  await bar(page).getByRole("button", { name: "Clear selection" }).click();
  await expect(bar(page)).toHaveCount(0);
});

test("files that refuse a change are counted and shown as they really are", async ({
  page,
  baseURL,
}) => {
  const names = ["mixed-a.txt", "mixed-b.txt", "mixed-c.txt"];
  const ids = await openLibrary(
    page,
    baseURL!,
    "select-mixed",
    names.map((name) => ({ name })),
  );
  await page.route(`**/api/files/${ids["mixed-b.txt"]}`, (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({
          status: 409,
          json: { error: { code: "conflict", message: "Try again later" } },
        })
      : route.continue(),
  );
  for (const name of names) await pick(page, name);
  await bar(page).getByRole("button", { name: "Access" }).click();
  await page.getByRole("menuitemradio", { name: "Anyone signed in" }).click();
  await expect(page.getByText(/1 of 3 files weren't changed/u)).toBeVisible();
  await expect(fileLink(page, "mixed-a.txt")).toHaveAccessibleName(
    /Anyone signed in/u,
  );
  await expect(fileLink(page, "mixed-b.txt")).not.toHaveAccessibleName(
    /Anyone signed in/u,
  );
  expect((await fileRecord(baseURL!, ids["mixed-b.txt"]!))?.visibility).toBe(
    "public",
  );
  expect((await fileRecord(baseURL!, ids["mixed-c.txt"]!))?.visibility).toBe(
    "protected",
  );
});
