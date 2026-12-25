import { expect, test } from "@playwright/test";

import {
  ADMIN,
  details,
  fileRecord,
  LEGACY_TOKEN,
  signInContext,
  uploadFile,
  viewer,
} from "./helpers";

// Access is a desired state. It changes on screen at once, and when the
// answer is lost the record itself decides: it went through, or nobody knows.
// Never "nothing was changed".

test("a lost answer to an access change is settled by the record itself", async ({
  context,
  page,
  baseURL,
}) => {
  const { id } = await uploadFile(
    baseURL!,
    LEGACY_TOKEN,
    "ambig-visibility.txt",
    "private",
  );
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto(`/files?q=ambig-visibility&sel=${id}`);

  let arrives = false;
  let sent = 0;
  await page.route(`**/api/files/${id}`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    sent += 1;
    if (arrives) await route.fetch();
    return route.abort();
  });

  // Never reached the server, which nobody here can know: back to how it was,
  // and neither outcome is promised.
  await expect(viewer(page, "ambig-visibility.txt")).toBeVisible();
  const opened = await details(page);
  const signedIn = opened.getByRole("radio", { name: "Signed in" });
  await signedIn.click();
  await expect(
    page.getByText("No confirmation. The change may or may not be saved."),
  ).toBeVisible();
  await expect(opened.getByRole("radio", { name: "Only you" })).toBeChecked();
  await expect(page.getByText(/nothing was changed/iu)).toHaveCount(0);
  expect((await fileRecord(baseURL!, id))?.visibility).toBe("private");
  // The message leaves by itself, so the next one can't be mistaken for it.
  await expect(page.getByText(/may or may not be saved/u)).toHaveCount(0, {
    timeout: 6_000,
  });

  // Stored, but the answer was lost: the choice simply stays.
  arrives = true;
  await signedIn.click();
  await expect.poll(() => sent).toBe(2);
  await expect
    .poll(async () => (await fileRecord(baseURL!, id))?.visibility)
    .toBe("protected");
  await page.waitForTimeout(500);
  await expect(signedIn).toBeChecked();
  await expect(page.getByText(/may or may not be saved/u)).toHaveCount(0);
  await page.reload();
  await details(page);
  await expect(signedIn).toBeChecked();
});
