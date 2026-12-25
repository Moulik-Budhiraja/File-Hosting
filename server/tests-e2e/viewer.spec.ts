import { expect, test, type Page } from "@playwright/test";
import sharp from "sharp";

import {
  ADMIN,
  ensureUser,
  expectFilesOf,
  fileItem,
  fileLink,
  fileRecord,
  seedLibrary,
  selected,
  signInContext,
  viewer,
  type SeededUser,
} from "./helpers";

// Opening a file, moving to the next one and closing it all happen in place,
// and the URL always says which file is open.

const NOTES = ["notes-one.txt", "notes-two.txt", "notes-three.txt"];
let reader: SeededUser;
let ids: Record<string, string>;

test.beforeAll(async ({ baseURL }) => {
  const seeded = await seedLibrary(
    baseURL!,
    "viewer-reader",
    NOTES.map((name) => ({ name, content: `Written in ${name}` })),
  );
  reader = seeded.user;
  ids = seeded.ids;
});

/** A document reload would lose this. */
async function markDocument(page: Page): Promise<() => Promise<boolean>> {
  await page.evaluate(() => {
    (window as unknown as { stillHere?: boolean }).stillHere = true;
  });
  return () =>
    page.evaluate(
      () => (window as unknown as { stillHere?: boolean }).stillHere === true,
    );
}

test("the keyboard opens a file, steps through its neighbours and closes it", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, reader.username, reader.password);
  await page.goto("/files");
  await fileLink(page, "notes-two.txt").focus();
  const sameDocument = await markDocument(page);

  await page.keyboard.press("Enter");
  await expect(viewer(page, "notes-two.txt")).toBeVisible();
  await expect(page.getByText("Written in notes-two.txt")).toBeVisible();
  expect(selected(page)).toBe(ids["notes-two.txt"]);

  // Files run from newest to oldest. Neither end leads anywhere further.
  await page.keyboard.press("ArrowRight");
  await expect(viewer(page, "notes-one.txt")).toBeVisible();
  await expect(page.getByText("Written in notes-one.txt")).toBeVisible();
  expect(selected(page)).toBe(ids["notes-one.txt"]);
  await expect(page.getByRole("button", { name: "Next file" })).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(viewer(page, "notes-one.txt")).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(viewer(page, "notes-three.txt")).toBeVisible();
  await expect(page.getByRole("button", { name: "Previous file" })).toHaveCount(
    0,
  );

  // Closing lands on the file last looked at, so arrows go on from there.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(selected(page)).toBeNull();
  await expect(fileLink(page, "notes-three.txt")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(fileLink(page, "notes-two.txt")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(viewer(page, "notes-two.txt")).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await sameDocument()).toBe(true);
});

test("Back closes an opened file however many were stepped through, and Forward reopens it", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, reader.username, reader.password);
  await page.goto("/files");
  await fileLink(page, "notes-three.txt").click();
  await page.getByRole("button", { name: "Next file" }).click();
  await page.getByRole("button", { name: "Next file" }).click();
  await expect(viewer(page, "notes-one.txt")).toBeVisible();

  await page.goBack();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/files$/u);
  await expect(fileItem(page, "notes-three.txt")).toBeVisible();

  await page.goForward();
  await expect(viewer(page, "notes-one.txt")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(fileItem(page, "notes-one.txt")).toBeVisible();
});

test("once a file is closed, Back leaves the library instead of opening it again", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, reader.username, reader.password);
  await page.goto("/account");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Files" })
    .click();
  await fileLink(page, "notes-three.txt").click();
  await page.getByRole("button", { name: "Next file" }).click();
  await expect(viewer(page, "notes-two.txt")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/files$/u);
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Account");

  // Opened from a link there is nothing to go back to, and closing still works.
  await page.goto(`/files?sel=${ids["notes-two.txt"]}`);
  await expect(page.getByText("Written in notes-two.txt")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).toHaveURL(/\/files$/u);
});

test("a link to a file opens it over the library, before any script has run", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, reader.username, reader.password);
  const link = `/files?sel=${ids["notes-two.txt"]}`;
  const html = await (await context.request.get(link)).text();
  expect(html).toContain('aria-label="notes-two.txt"');

  await page.goto(link);
  await expect(viewer(page, "notes-two.txt")).toBeVisible();
  await expect(page.getByText("Written in notes-two.txt")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(viewer(page, "notes-one.txt")).toBeVisible();
  await page.reload();
  await expect(viewer(page, "notes-one.txt")).toBeVisible();
  // The text is fetched by the script, so from here on keys are heard.
  await expect(page.getByText("Written in notes-one.txt")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("heading", { name: "My files" })).toBeVisible();
  await expect(fileItem(page, "notes-two.txt")).toBeVisible();
});

test("a link to a file that is gone shows the library without it", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, reader.username, reader.password);
  for (const gone of ["zzzzzz9", "not-an-id"]) {
    const asked: string[] = [];
    const record = (request: { url: () => string }) => {
      if (request.url().includes(`/api/files/${gone}`)) asked.push(gone);
    };
    page.on("request", record);
    await page.goto(`/files?sel=${gone}&kind=other`);
    await expect.poll(() => selected(page)).toBeNull();
    expect(new URL(page.url()).searchParams.get("kind")).toBe("other");
    await expect(fileItem(page, "notes-one.txt")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(asked.length).toBeLessThanOrEqual(1);
    page.off("request", record);
  }
});

test("the link copied from a file opens it for someone without an account", async ({
  browser,
  context,
  page,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signInContext(context, baseURL!, reader.username, reader.password);
  await page.goto(`/files?sel=${ids["notes-two.txt"]}`);
  const opened = viewer(page, "notes-two.txt");
  await opened.getByRole("button", { name: "Copy link" }).click();
  await expect(opened.getByRole("button", { name: "Copied" })).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toBe(`${baseURL}/${ids["notes-two.txt"]}`);

  const visitor = await browser.newContext();
  const shared = await visitor.newPage();
  await shared.goto(link);
  await expect(
    shared.getByRole("heading", { name: "notes-two.txt" }),
  ).toBeVisible();
  await expect(shared.getByText("Written in notes-two.txt")).toBeVisible();
  await visitor.close();
});

test("a picture shows at once, zooms to its own pixels, and Escape leaves one step at a time", async ({
  context,
  page,
  baseURL,
}) => {
  const picture = await sharp({
    create: { width: 1600, height: 900, channels: 3, background: "#3a7bd5" },
  })
    .png()
    .toBuffer();
  const { user, ids: pictures } = await seedLibrary(baseURL!, "viewer-image", [
    { name: "blue-field.png", content: picture, type: "image/png" },
  ]);
  const id = pictures["blue-field.png"]!;
  await expect
    .poll(
      async () => {
        const api = context.request;
        await signInContext(context, baseURL!, user.username, user.password);
        const list = (await (await api.get("/api/files?owner=me")).json()) as {
          items: Array<{ stored_image: unknown }>;
        };
        return list.items[0]?.stored_image;
      },
      { timeout: 20_000, intervals: [250] },
    )
    .toBeTruthy();

  await page.goto(`/files?sel=${id}`);
  const image = page.getByRole("img", { name: "blue-field.png" });
  await expect(image).toBeVisible();
  await expect(page.getByText("1600 × 900")).toBeVisible();
  const fitted = (await image.boundingBox())!;
  expect(fitted.width / fitted.height).toBeCloseTo(16 / 9, 1);

  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByRole("button", { name: "Zoom out" })).toBeVisible();
  expect((await image.boundingBox())!.width).toBeGreaterThan(fitted.width);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();
  await expect(viewer(page, "blue-field.png")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("someone else's file can be opened but not changed", async ({
  context,
  page,
  baseURL,
}) => {
  const guest = await ensureUser(baseURL!, "viewer-guest", "member");
  await signInContext(context, baseURL!, guest.username, guest.password);
  await page.goto(`/files?scope=all&sel=${ids["notes-one.txt"]}`);
  const opened = viewer(page, "notes-one.txt");
  await expect(opened.getByText("Anyone with the link")).toBeVisible();
  // Members never see who another account is, not even part of its id.
  await expect(opened.getByText("another user")).toBeVisible();
  await expect(opened.getByRole("radio")).toHaveCount(0);
  await expect(opened.getByRole("button", { name: "Add tag" })).toHaveCount(0);
  await opened.getByRole("button", { name: "More" }).click();
  const menu = page.getByRole("menu", { name: "notes-one.txt" });
  await expect(menu.getByRole("menuitem", { name: "Download" })).toBeVisible();
  for (const name of ["Tags", "Access", "Owner", "Delete"])
    await expect(menu.getByRole("menuitem", { name })).toHaveCount(0);

  // The same record is out of reach through the API too.
  const refused = await context.request.patch(
    `/api/files/${ids["notes-one.txt"]}`,
    { data: { visibility: "private" }, headers: { origin: baseURL! } },
  );
  expect(refused.status()).toBeGreaterThanOrEqual(403);
  expect((await fileRecord(baseURL!, ids["notes-one.txt"]!))?.visibility).toBe(
    "public",
  );
});

test("an admin hands a file to another account", async ({
  context,
  page,
  baseURL,
}) => {
  const { ids: handed } = await seedLibrary(baseURL!, "viewer-giver", [
    { name: "handed-over.txt" },
  ]);
  const taker = await ensureUser(baseURL!, "viewer-taker", "member");
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto(`/files?sel=${handed["handed-over.txt"]}`);
  const opened = viewer(page, "handed-over.txt");
  await expect(opened.getByText("viewer-giver")).toBeVisible();
  await opened.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Owner" }).click();
  await page.getByRole("menuitemradio", { name: "viewer-taker" }).click();
  await expect(opened.getByText("viewer-taker")).toBeVisible();
  await expect
    .poll(
      async () =>
        (await fileRecord(baseURL!, handed["handed-over.txt"]!))?.owner_id,
    )
    .toBe(taker.id);
  await expectFilesOf(page, ADMIN.username);
});
