import { expect, test, type Page } from "@playwright/test";

import {
  fileItem,
  fileLink,
  fileRecord,
  seedLibrary,
  selected,
  signInContext,
  viewer,
} from "./helpers";

// Deleting is the one thing that can't be undone, so it always asks for the
// name, and never claims more than the server confirmed.

async function openDelete(page: Page, name: string) {
  await viewer(page, name).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog", { name: `Delete ${name}?` });
  await expect(dialog).toBeVisible();
  return {
    dialog,
    field: dialog.getByLabel(`Type ${name} to confirm`),
    confirm: dialog.getByRole("button", { name: "Delete file" }),
  };
}

test("a file goes only once its exact name is typed, and the next one opens", async ({
  context,
  page,
  baseURL,
}) => {
  const { user, ids } = await seedLibrary(baseURL!, "delete-owner", [
    { name: "keep-me.txt" },
    { name: "Remove Me.txt" },
  ]);
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto(`/files?sel=${ids["Remove Me.txt"]}`);
  const { dialog, field, confirm } = await openDelete(page, "Remove Me.txt");
  await expect(dialog).toContainText("cannot be undone");
  await expect(field).toBeFocused();
  for (const wrong of ["", "remove me.txt", "Remove Me", "Remove Me.tx"]) {
    await field.fill(wrong);
    await expect(confirm).toBeDisabled();
    await field.press("Enter");
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(viewer(page, "Remove Me.txt")).toBeVisible();
  expect(await fileRecord(baseURL!, ids["Remove Me.txt"]!)).not.toBeNull();

  const again = await openDelete(page, "Remove Me.txt");
  await again.field.fill("Remove Me.txt");
  await again.confirm.click();
  await expect(viewer(page, "keep-me.txt")).toBeVisible();
  expect(selected(page)).toBe(ids["keep-me.txt"]);
  await page.keyboard.press("Escape");
  await expect(fileItem(page, "keep-me.txt")).toBeVisible();
  await expect(fileItem(page, "Remove Me.txt")).toHaveCount(0);
  expect(await fileRecord(baseURL!, ids["Remove Me.txt"]!)).toBeNull();
  await page.reload();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
});

test("a name holding a space no keyboard has can still be typed", async ({
  context,
  page,
  baseURL,
}) => {
  // A Mac puts a narrow no-break space before PM in a screenshot's name.
  const name = "Screenshot at 9.41.07\u202fPM.txt";
  const { user, ids } = await seedLibrary(baseURL!, "delete-screenshot", [
    { name },
  ]);
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto("/files");
  await page.getByRole("checkbox").focus();
  await page.keyboard.press("Delete");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Screenshot at 9.41.07 PM.txt");
  await dialog.getByRole("button", { name: "Delete file" }).click();
  await expect(page.getByRole("heading", { name: "No files" })).toBeVisible();
  expect(await fileRecord(baseURL!, ids[name]!)).toBeNull();
});

test("several files ask for their number", async ({
  context,
  page,
  baseURL,
}) => {
  const names = ["batch-1.txt", "batch-2.txt", "batch-3.txt"];
  const { user, ids } = await seedLibrary(baseURL!, "delete-many", [
    { name: "batch-stays.txt" },
    ...names.map((name) => ({ name })),
  ]);
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto("/files");
  for (const name of names)
    await fileLink(page, name).click({ modifiers: ["ControlOrMeta"] });
  await page.keyboard.press("Delete");
  const dialog = page.getByRole("dialog", { name: "Delete 3 files?" });
  const confirm = dialog.getByRole("button", { name: "Delete files" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel("Type 3 to confirm").fill("3");
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("checkbox")).toHaveCount(1);
  await expect(page.getByRole("toolbar")).toHaveCount(0);
  for (const name of names)
    expect(await fileRecord(baseURL!, ids[name]!)).toBeNull();
  expect(await fileRecord(baseURL!, ids["batch-stays.txt"]!)).not.toBeNull();
});

test("a delete in progress can't be dismissed until the server has answered", async ({
  context,
  page,
  baseURL,
}) => {
  const { user, ids } = await seedLibrary(baseURL!, "busy-owner", [
    { name: "busy-delete.txt" },
  ]);
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto(`/files?sel=${ids["busy-delete.txt"]}`);
  // Hold the real request back. Its outcome is not made up.
  await page.route("**/api/files/*", async (route) => {
    if (route.request().method() === "DELETE")
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue();
  });
  const { dialog, field, confirm } = await openDelete(page, "busy-delete.txt");
  await field.fill("busy-delete.txt");
  await confirm.click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "No files" })).toBeVisible();
});

test("a lost answer is settled by asking whether the file is still there", async ({
  context,
  page,
  baseURL,
}) => {
  const { user, ids } = await seedLibrary(baseURL!, "delete-lost", [
    { name: "unsure.txt" },
  ]);
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto(`/files?sel=${ids["unsure.txt"]}`);
  let arrives = false;
  await page.route("**/api/files/*", async (route) => {
    if (route.request().method() !== "DELETE") return route.continue();
    if (arrives) await route.fetch();
    return route.abort("connectionreset");
  });

  // It never reached the server, which nobody here can know: the file stays,
  // and neither outcome is promised.
  const { dialog, field, confirm } = await openDelete(page, "unsure.txt");
  await field.fill("unsure.txt");
  await confirm.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "The file may or may not have been deleted",
  );
  await expect(confirm).toBeEnabled();
  expect(await fileRecord(baseURL!, ids["unsure.txt"]!)).not.toBeNull();

  // It did, and only the answer was lost: that is a delete like any other.
  arrives = true;
  await confirm.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "No files" })).toBeVisible();
  expect(await fileRecord(baseURL!, ids["unsure.txt"]!)).toBeNull();
});
