import { expect, test, type Page } from "@playwright/test";

import {
  ADMIN,
  apiContext,
  ensureUser,
  fileItem,
  fileRecord,
  seedLibrary,
  signInContext,
  viewer,
} from "./helpers";

interface Chosen {
  name: string;
  text: string;
  type?: string;
}

async function choose(page: Page, files: Chosen[]): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload" }).first().click();
  await (
    await chooser
  ).setFiles(
    files.map(({ name, text, type }) => ({
      name,
      mimeType: type ?? "text/plain",
      buffer: Buffer.from(text),
    })),
  );
  // The sheet takes the keyboard, so Enter is meant for it from here on.
  await expect(page.getByRole("dialog").locator(":focus")).toHaveCount(1);
}

const tray = (page: Page) => page.getByRole("region", { name: "Uploads" });

async function storedId(page: Page, name: string): Promise<string> {
  const id = await fileItem(page, name).getAttribute("data-id");
  expect(id).toBeTruthy();
  return id!;
}

test("files are renamed, tagged and limited in the sheet before anything is sent", async ({
  context,
  page,
  baseURL,
}) => {
  const { user } = await seedLibrary(baseURL!, "upload-owner", [
    { name: "already-here.txt", tags: ["Quarry"] },
  ]);
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto("/files");
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/files"))
      sent.push(request.url());
  });

  await choose(page, [
    { name: "IMG_0001.txt", text: "first" },
    { name: "IMG_0002.txt", text: "second" },
    { name: "IMG_0003.txt", text: "third" },
  ]);
  const sheet = page.getByRole("dialog", { name: "Upload 3 files" });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel("Name for IMG_0001.txt").fill("north face & café.txt");
  await sheet.getByRole("button", { name: "Remove IMG_0002.txt" }).click();
  // Known tags are offered as they are written, new ones are taken as typed.
  const tags = page.getByRole("dialog").getByLabel("Tags", { exact: true });
  await tags.fill("qua");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Quarry" })
    .click();
  await tags.fill("survey");
  await tags.press("Enter");
  await page.getByRole("radio", { name: "Only you" }).click();

  // A file without a name can't be sent.
  const renamed = page.getByLabel("Name for IMG_0003.txt");
  await renamed.fill("  ");
  const upload = page
    .getByRole("dialog", { name: "Upload 2 files" })
    .getByRole("button", { name: "Upload", exact: true });
  await expect(upload).toBeDisabled();
  await renamed.fill("south face.txt");
  expect(sent).toEqual([]);
  await upload.click();

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(tray(page).getByRole("status")).toHaveText("2 files uploaded");
  await expect(fileItem(page, "south face.txt")).toBeVisible();
  const id = await storedId(page, "north face & café.txt");
  const record = await fileRecord(baseURL!, id);
  expect(record).toMatchObject({
    name: "north face & café.txt",
    visibility: "private",
    owner_id: user.id,
    size: 5,
  });
  expect([...record!.tags].sort()).toEqual(["Quarry", "survey"]);
  expect(await (await context.request.get(`/raw/${id}`)).text()).toBe("first");
  expect(sent).toHaveLength(2);
  await expect(tray(page)).toHaveCount(0, { timeout: 6_000 });
});

test("a drop opens the sheet with the current tag, and Enter sends it", async ({
  context,
  page,
  baseURL,
}) => {
  const { user } = await seedLibrary(baseURL!, "upload-drop", [
    { name: "in-the-tag.txt", tags: ["Dropzone"] },
  ]);
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto("/files?tag=Dropzone");
  await expect(fileItem(page, "in-the-tag.txt")).toBeVisible();

  const data = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(
      new File(["dropped bytes"], "dropped.txt", { type: "text/plain" }),
    );
    return transfer;
  });
  const body = page.locator("body");
  await body.dispatchEvent("dragenter", { dataTransfer: data });
  await expect(page.getByText("Drop to upload to Dropzone")).toBeVisible();
  await body.dispatchEvent("drop", { dataTransfer: data });
  await expect(page.getByText("Drop to upload to Dropzone")).toHaveCount(0);
  const sheet = page.getByRole("dialog", { name: "Upload 1 file" });
  await expect(
    sheet.getByRole("button", { name: "Remove tag Dropzone" }),
  ).toBeVisible();
  await expect(sheet.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(fileItem(page, "dropped.txt")).toBeVisible();
  const record = await fileRecord(
    baseURL!,
    await storedId(page, "dropped.txt"),
  );
  expect(record).toMatchObject({ tags: ["Dropzone"], visibility: "public" });
});

test("a lost reply says so, keeps the other files, and only sends again when asked", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await ensureUser(baseURL!, "upload-lost", "member");
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto("/files");
  let sent = 0;
  await page.route(
    (url) => url.searchParams.get("name") === "lost.txt",
    async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      sent += 1;
      // The first one arrives and is stored, but the answer never comes back.
      if (sent > 1) return route.continue();
      await route.fetch();
      return route.abort("connectionreset");
    },
  );
  await choose(page, [
    { name: "lost.txt", text: "lost" },
    { name: "fine.txt", text: "fine" },
  ]);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Upload", exact: true })
    .click();
  await expect(tray(page).getByRole("status")).toHaveText(
    "1 of 2 not confirmed",
  );
  await expect(tray(page)).toContainText(
    "Connection lost. Check the list before retrying.",
  );
  await expect(page.getByText(/nothing was changed/iu)).toHaveCount(0);
  await expect(fileItem(page, "fine.txt")).toBeVisible();
  // The list it says to check already has it.
  await expect(fileItem(page, "lost.txt")).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(sent).toBe(1);

  await tray(page).getByRole("button", { name: "Retry" }).click();
  await expect(tray(page).getByRole("status")).toHaveText("2 files uploaded");
  expect(sent).toBe(2);
});

test("a file the server refuses for its size names the reason and offers no retry", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await ensureUser(baseURL!, "upload-large", "member");
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto("/files");
  await page.route(
    (url) => url.searchParams.get("name") === "huge.bin",
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 413,
            json: { error: { code: "file_too_large", message: "Too large" } },
          })
        : route.continue(),
  );
  await choose(page, [{ name: "huge.bin", text: "pretend this is huge" }]);
  await page.keyboard.press("Enter");
  await expect(tray(page)).toContainText("Too large");
  await expect(tray(page).getByRole("button", { name: "Retry" })).toHaveCount(
    0,
  );
  await tray(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(tray(page)).toHaveCount(0);
});

test("a session that ends during an upload leads to sign-in without API wording", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto("/files?kind=other");
  await page.route(
    (url) => url.pathname === "/api/files" && url.searchParams.has("name"),
    (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 401,
            json: {
              error: {
                code: "unauthorized",
                message: "A valid bearer token is required",
              },
            },
          })
        : route.continue(),
  );
  await choose(page, [{ name: "notes.txt", text: "synthetic" }]);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Upload", exact: true })
    .click();
  await page.waitForURL(/\/login\?.*expired=1/u);
  expect(new URL(page.url()).searchParams.get("next")).toBe(
    "/files?kind=other",
  );
  await expect(page.getByText("Session expired.")).toBeVisible();
  await expect(page.getByText(/bearer/iu)).toHaveCount(0);

  const api = await apiContext(baseURL!);
  const signedOut = await api.post("/api/files?name=anonymous.txt", {
    data: "x",
    headers: { origin: baseURL! },
  });
  expect(signedOut.status()).toBe(401);
  await api.dispose();
});

test("the newest upload can be opened straight away", async ({
  context,
  page,
  baseURL,
}) => {
  const user = await ensureUser(baseURL!, "upload-open", "member");
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto("/files");
  await expect(page.getByRole("heading", { name: "No files" })).toBeVisible();
  await choose(page, [
    { name: "report.md", text: "# Findings", type: "text/markdown" },
  ]);
  await page.keyboard.press("Enter");
  await fileItem(page, "report.md").getByRole("link").click();
  await expect(viewer(page, "report.md")).toBeVisible();
  await expect(page.getByText("# Findings")).toBeVisible();
});
