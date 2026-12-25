import { expect, test } from "@playwright/test";

import {
  apiContext,
  ensureUser,
  fileItem,
  fileLink,
  seedLibrary,
  signInContext,
  uploadFile,
  viewer,
  type SeededUser,
} from "./helpers";

// The library loads 120 files at a time, so anything past that proves the
// server filters before it pages, and that scrolling brings the rest.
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
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("My files");

  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/files?")) requests.push(request.url());
  });
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(
    page.getByRole("menuitemradio", { name: "Me", exact: true }),
  ).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Everyone" }).click();
  await expect(page).toHaveURL(/scope=all/u);
  await expect(page.getByRole("heading", { name: "noise-pile" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All files");
  expect(requests.some((url) => url.includes("owner=me"))).toBe(false);

  // The choice survives a reload, and taking it back leaves a clean URL.
  await page.reload();
  await expect(page.getByRole("heading", { name: "noise-pile" })).toBeVisible();
  await page.getByRole("button", { name: "Remove filter Everyone's" }).click();
  await expect(page).toHaveURL(/\/files$/u);
  await expect(page.getByRole("checkbox")).toHaveCount(3);
});

test("scrolling brings every file, and a big batch never buries the rest", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, owner.username, owner.password);
  await page.goto("/files?scope=all");
  const pile = page.getByRole("region", { name: /^noise-pile, / });
  await expect(pile.getByRole("button", { name: /^Show all/ })).toBeVisible();
  expect(await pile.getByRole("checkbox").count()).toBeLessThan(20);

  await page.goto("/files?scope=all&tag=noise-pile");
  await expect(page.getByRole("heading", { name: "noise-pile" })).toBeVisible();
  await page.mouse.move(800, 600);
  await expect(async () => {
    await page.mouse.wheel(0, 4000);
    await expect(page.getByRole("checkbox")).toHaveCount(NOISE, {
      timeout: 250,
    });
  }).toPass({ timeout: 10_000 });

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
  await page.goto("/files");
  const side = page.getByRole("navigation", { name: "Files" });
  await side.getByRole("link", { name: /^Field Trip/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Field Trip",
  );
  await expect(side.getByRole("link", { name: /^Field Trip/ })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(fileItem(page, "mine-tagged.txt")).toBeVisible();
  await expect(fileItem(page, "mine-needle.txt")).toHaveCount(0);

  await side.getByRole("link", { name: /^Untagged/ }).click();
  await expect(fileItem(page, "mine-needle.txt")).toBeVisible();
  await expect(fileItem(page, "mine-tagged.txt")).toHaveCount(0);

  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Field Trip",
  );
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("My files");

  const kinds = page.getByRole("group", { name: "Kind of file" });
  await kinds.getByRole("button", { name: "Images" }).click();
  await expect(
    page.getByRole("heading", { name: "No files match" }),
  ).toBeVisible();
  await kinds.getByRole("button", { name: "Other" }).click();
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("menuitemradio", { name: "Private" }).click();
  await expect(fileItem(page, "mine-tagged.txt")).toBeVisible();
  await expect(fileItem(page, "mine-needle.txt")).toHaveCount(0);
  await page.reload();
  await expect(kinds.getByRole("button", { name: "Other" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByRole("button", { name: "Remove filter Private" }),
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
  await page.getByRole("button", { name: "List", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "List", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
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

  // The next view is one the page has no answer for yet.
  await page.route("**/api/files?**", (route) =>
    route.fulfill({ status: 503, json: { error: { code: "offline" } } }),
  );
  await page.getByRole("button", { name: "Filter" }).click();
  await page.getByRole("menuitemradio", { name: "Everyone" }).click();
  const failed = page.getByRole("alert").filter({ hasText: "Couldn't load" });
  await expect(failed).toBeVisible();
  await expect(page.getByText(/\/api\//u)).toHaveCount(0);
  await page.unroute("**/api/files?**");
  await failed.getByRole("button", { name: "Retry" }).click();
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
