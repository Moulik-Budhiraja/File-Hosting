import { expect, test } from "@playwright/test";

import {
  apiContext,
  ensureUser,
  fileItem,
  fileLink,
  inFilters,
  mainLink,
  seedLibrary,
  signInContext,
  uploadFile,
  viewer,
  type SeededUser,
} from "./helpers";

// A page comes with its first 120 files, so more than that proves that the
// server filters before it cuts them off, and that the rest arrive by
// themselves.
const PAGE = 120;
const NOISE = PAGE + 15;

let owner: SeededUser;
let ownIds: Record<string, string>;

test.beforeAll(async ({ baseURL }) => {
  // None are public, so no link pictures are queued up for them.
  const seeded = await seedLibrary(baseURL!, "mine-owner", [
    { name: "mine-needle.txt" },
    { name: "mine-export-with-a-name-that-goes-on-for-a-while.txt" },
    { name: "mine-tagged.txt", tags: ["Field Trip"], visibility: "private" },
  ]);
  owner = seeded.user;
  ownIds = seeded.ids;
  const { bearer, ids } = await seedLibrary(baseURL!, "mine-noise", []);
  const names = Array.from(
    { length: NOISE },
    (_, index) => `noise-${index}.txt`,
  ).filter((name) => !ids[name]);
  while (names.length > 0)
    await Promise.all(
      names
        .splice(0, 8)
        .map((name) =>
          uploadFile(baseURL!, bearer, name, "protected", "x", "text/plain", [
            "noise-pile",
          ]),
        ),
    );
});

test("a member's own files are found behind a full page of others' files", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, owner.username, owner.password);
  // They all belong to the first answer, which the server puts in the page.
  const html = await (await context.request.get("/files")).text();
  expect(html).toContain("mine-needle.txt");
  expect(html).not.toContain("noise-");

  await page.goto("/files");
  await expect(fileItem(page, "mine-needle.txt")).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(3);
  await page.waitForLoadState("networkidle");

  // Every file is here by now, so nothing has to be asked for.
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/")) requests.push(request.url());
  });
  await inFilters(page, async (panel) => {
    await expect(
      panel.getByRole("radio", { name: "You", exact: true }),
    ).toBeChecked();
    await panel.getByRole("radio", { name: "Everyone" }).click();
  });
  await expect(page).toHaveURL(/scope=all/u);
  await expect(page.getByRole("heading", { name: "noise-pile" })).toBeVisible();
  expect(requests).toEqual([]);

  // The choice survives a reload, and taking it back leaves a clean URL.
  await page.reload();
  await expect(page.getByRole("heading", { name: "noise-pile" })).toBeVisible();
  await page.getByRole("button", { name: "Remove filter Everyone’s" }).click();
  await expect(page).toHaveURL(/\/files$/u);
  await expect(page.getByRole("checkbox")).toHaveCount(3);
});

test("a big batch never buries the rest, opens in place, and scrolls to its end", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, owner.username, owner.password);
  await page.goto("/files?scope=all");
  const pile = page.getByRole("region", { name: /^noise-pile, / });
  const rest = pile.getByRole("link", { name: /^Show \d+ more files$/ });
  await expect(rest).toBeVisible();
  const folded = await pile.getByRole("checkbox").count();
  expect(folded).toBeLessThan(20);
  await rest.click();
  await expect(page).toHaveURL(/\/files\?scope=all$/u);
  await expect(rest).toHaveCount(0);
  await pile.getByRole("button", { name: "Show less" }).click();
  await expect(rest).toBeVisible();

  await page.setViewportSize({ width: 700, height: 400 });
  await page.goto("/files?scope=all&tag=noise-pile");
  await expect(page.getByRole("heading", { name: "noise-pile" })).toBeVisible();
  await expect(page.getByText(`${NOISE} files`, { exact: true })).toBeVisible();
  // Only what is near the screen is drawn. The oldest file is at the end.
  expect(await page.getByRole("checkbox").count()).toBeLessThan(NOISE);
  await expect(fileItem(page, "noise-0.txt")).toHaveCount(0);
  await page.keyboard.press("End");
  await expect(fileItem(page, "noise-0.txt")).toBeInViewport();

  // A file far past the first page still opens from its link.
  const listed = await context.request.get(
    "/api/files?limit=120&tag=noise-pile&name=noise-0.txt",
  );
  const [first] = ((await listed.json()) as { items: Array<{ id: string }> })
    .items;
  await page.goto(`/files?scope=all&tag=noise-pile&sel=${first!.id}`);
  await expect(viewer(page, "noise-0.txt")).toBeVisible();
});

test("tags, kinds and access narrow the list through the URL", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, owner.username, owner.password);
  const title = page.getByRole("heading", { level: 1 });
  await page.goto("/files");
  // The title of a group leads to all files with its tag.
  await page.getByRole("link", { name: "Field Trip", exact: true }).click();
  await expect(title).toHaveText("Field Trip");
  await expect(fileItem(page, "mine-tagged.txt")).toBeVisible();
  await expect(fileItem(page, "mine-needle.txt")).toHaveCount(0);

  // So does the page with all of the tags.
  await mainLink(page, "Tags").click();
  await expect(title).toHaveText("Tags");
  await expect(
    page.getByRole("link", { name: "Field Trip, 1 file" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Untagged, 2 files" }).click();
  await expect(title).toHaveText("Untagged");
  await expect(fileItem(page, "mine-needle.txt")).toBeVisible();
  await expect(fileItem(page, "mine-tagged.txt")).toHaveCount(0);

  await page.goBack();
  await expect(title).toHaveText("Tags");
  await page.goBack();
  await expect(title).toHaveText("Field Trip");
  await page.goBack();
  await expect(title).toHaveText("Files");

  await inFilters(page, async (panel) => {
    await panel.getByRole("radio", { name: "Pictures" }).click();
    await expect(
      page.getByRole("heading", { name: "No files match" }),
    ).toBeAttached();
    await panel.getByRole("radio", { name: "Other" }).click();
    await panel.getByRole("radio", { name: "Only you" }).click();
  });
  await expect(fileItem(page, "mine-tagged.txt")).toBeVisible();
  await expect(fileItem(page, "mine-needle.txt")).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Remove filter Other" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Remove filter Only you" }),
  ).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(1);
});

test("the list layout keeps each fact on one line and stays chosen", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, owner.username, owner.password);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/files");
  await inFilters(page, (panel) =>
    panel.getByRole("radio", { name: "List" }).click(),
  );
  await page.reload();
  await inFilters(page, (panel) =>
    expect(panel.getByRole("radio", { name: "List" })).toBeChecked(),
  );
  const row = fileLink(page, "mine-tagged.txt");
  await expect(row).toContainText("Field Trip");
  await expect(row).toContainText("15 B");
  for (const fact of ["Field Trip", "15 B", /\d:\d\d [AP]M$/u]) {
    const lines = await row.getByText(fact).evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return new Set(
        Array.from(range.getClientRects(), (box) => Math.round(box.top)),
      ).size;
    });
    expect(lines, String(fact)).toBe(1);
  }
});

test("an empty library offers one thing to do, and a failed load offers Retry", async ({
  context,
  page,
  baseURL,
}) => {
  const empty = await ensureUser(baseURL!, "library-empty", "member");
  await signInContext(context, baseURL!, empty.username, empty.password);
  await page.goto("/files");
  await expect(page.getByRole("heading", { name: "No files" })).toBeVisible();
  await expect(
    page.getByRole("main").getByRole("button", { name: "Upload" }).last(),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(
    0,
  );

  // From the settings, the page has no files of its own yet.
  await page.goto("/account");
  for (const path of ["**/api/files?**", "**/api/library"])
    await page.route(path, (route) =>
      route.fulfill({ status: 503, json: { error: { code: "offline" } } }),
    );
  await mainLink(page, "Files").click();
  const failed = page.getByRole("alert").filter({ hasText: "Couldn't load" });
  await expect(failed).toBeVisible();
  await expect(page.getByText(/\/api\//u)).toHaveCount(0);
  await page.unrouteAll();
  await failed.getByRole("button", { name: "Retry" }).click();
  await page.getByRole("button", { name: "Show everyone's files" }).click();
  await expect(page.getByRole("heading", { name: "noise-pile" })).toBeVisible();
});

test("a private file never reaches another member's library", async ({
  baseURL,
}) => {
  const { bearer } = await seedLibrary(baseURL!, "library-empty", []);
  const api = await apiContext(baseURL!);
  const headers = { authorization: `Bearer ${bearer}` };
  const list = await api.get("/api/files?name=mine-*", { headers });
  const names = ((await list.json()) as { items: Array<{ name: string }> })
    .items;
  expect(names.map((file) => file.name)).toEqual([
    "mine-export-with-a-name-that-goes-on-for-a-while.txt",
    "mine-needle.txt",
  ]);
  const tags = await (await api.get("/api/tags", { headers })).text();
  expect(tags).not.toContain("Field Trip");
  const direct = await api.get(`/api/files/${ownIds["mine-tagged.txt"]}`, {
    headers,
  });
  expect(direct.status()).toBe(404);
  await api.dispose();
});
