import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import {
  ADMIN,
  createApiKeyFor,
  ensureUser,
  fileItem,
  librarySearch,
  nextAddress,
  seedAggregateKeys,
  seedLibrary,
  signInContext,
  viewer,
  type SeededUser,
} from "./helpers";

/** Resume a task URL in a fresh tab after the session died. Reusing the
 * original page across an auth boundary can stall on sockets left by its
 * aborted in-flight fetches; a returning user opens a new tab anyway. */
async function resumeAfterExpiry(
  context: BrowserContext,
  page: Page,
): Promise<Page> {
  const taskUrl = page.url();
  await page.close();
  await context.clearCookies();
  const resumed = await context.newPage();
  await resumed.goto(taskUrl);
  return resumed;
}

// Reauthenticate through the real login form and land back on the task.
async function relogin(
  page: Page,
  username: string,
  password: string,
  landing: RegExp,
): Promise<void> {
  await page.waitForURL(/\/login\?.*expired=1/);
  // Preserve the legacy synthetic client header without granting it trust. The
  // production route ignores it unless the separate ingress proof is configured;
  // using a context header also avoids intercepting the reauth navigation.
  await page.context().setExtraHTTPHeaders({ "x-real-ip": nextAddress() });
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(landing);
}

// P3-1 regression: signing in again must return to the COMPLETE task: the same
// search, filters, page and opened record. Stale ones must degrade safely.

test("expiry in the library returns to the same tag, search and opened file", async ({
  context,
  page,
  baseURL,
}) => {
  const { user, ids } = await seedLibrary(baseURL!, "restore-owner", [
    { name: "restore-a.txt", tags: ["Restore"], visibility: "private" },
    { name: "restore-b.txt", tags: ["Restore"], visibility: "private" },
    { name: "elsewhere.txt" },
  ]);
  await signInContext(context, baseURL!, user.username, user.password);
  await page.goto("/files?tag=Restore&kind=other&visibility=private");
  await librarySearch(page).fill("restore-");
  await fileItem(page, "restore-a.txt").getByRole("link").click();
  await expect(viewer(page, "restore-a.txt")).toBeVisible();
  const task = new URL(page.url());
  expect(Object.fromEntries(task.searchParams)).toEqual({
    tag: "Restore",
    kind: "other",
    visibility: "private",
    q: "restore-",
    sel: ids["restore-a.txt"],
  });

  // The session dies out of band. The next page load asks to sign in again.
  await context.clearCookies();
  await page.reload();
  await relogin(page, user.username, user.password, /\/files\?/);

  expect(page.url()).toBe(task.href);
  await expect(viewer(page, "restore-a.txt")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(librarySearch(page)).toHaveValue("restore-");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Restore");
  await expect(fileItem(page, "restore-b.txt")).toBeVisible();
  await expect(fileItem(page, "elsewhere.txt")).toHaveCount(0);
});

test("expiry on Keys page 2 with a selected key restores page, history, and the confirm dialog", async ({
  context,
  page,
  baseURL,
}) => {
  await seedAggregateKeys(baseURL!);
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto("/keys");
  await expect(page.getByRole("button", { name: "Next" })).toBeEnabled();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("button", { name: "Previous" })).toBeEnabled();

  // Select a key on page 2: its revoke confirmation is the selection.
  await page
    .getByRole("button", { name: /^Revoke / })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: /^Revoke / });
  await expect(dialog).toBeVisible();
  const dialogName = /Revoke (.+)\?/.exec(await dialog.innerText())?.[1];
  expect(dialogName).toBeTruthy();
  await expect(page).toHaveURL(/cursor=/);
  await expect(page).toHaveURL(/sel=/);
  await expect(page).toHaveURL(/prev=/);

  // Session dies out of band; the task URL survives reauth.
  const resumed = await resumeAfterExpiry(context, page);
  await relogin(resumed, ADMIN.username, ADMIN.password, /\/keys\?/);

  // Complete restoration: the same confirm dialog for the same key…
  await expect(
    resumed.getByRole("dialog", { name: `Revoke ${dialogName}?` }),
  ).toBeVisible();
  await resumed.getByRole("button", { name: "Cancel", exact: true }).click();
  // …on the same page, with working backward history.
  const prev = resumed.getByRole("button", { name: "Previous" });
  await expect(prev).toBeEnabled();
  await prev.click();
  await expect(
    resumed.getByRole("button", { name: "Previous" }),
  ).toBeDisabled();
  await expect(resumed.getByRole("button", { name: "Next" })).toBeEnabled();
  await resumed.close();
});

test("Keys admin scope and search restore after reauth", async ({
  context,
  page,
  baseURL,
}) => {
  // A dedicated admin keeps this independent of the shared fixture
  // account's active-key cap.
  const admin: SeededUser = await ensureUser(
    baseURL!,
    "scope-restore-admin",
    "admin",
  );
  const ownKeyName = "admin-own-restore-key";
  await createApiKeyFor(baseURL!, admin.id, ownKeyName);
  // Enough keys that the page offers a search at all.
  await seedAggregateKeys(baseURL!);
  await signInContext(context, baseURL!, admin.username, admin.password);
  await page.goto("/keys");
  await page.getByRole("button", { name: "Mine", exact: true }).click();
  await expect(page).toHaveURL(/scope=mine/);
  await page.getByLabel(/search key name/i).fill("admin-own-restore");
  await expect(
    page.getByRole("cell", { name: ownKeyName, exact: true }),
  ).toBeVisible();
  // Wait for the debounced query to reach the URL before the session dies,
  // otherwise the task state under test was never persisted.
  await expect(page).toHaveURL(/q=admin-own-restore/);

  const resumed = await resumeAfterExpiry(context, page);
  await relogin(resumed, admin.username, admin.password, /\/keys\?/);

  await expect(
    resumed.getByRole("group", { name: "Key owner filter" }),
  ).toBeVisible();
  await expect(resumed.getByRole("button", { name: "Mine" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(resumed.getByLabel(/search key name/i)).toHaveValue(
    "admin-own-restore",
  );
  await expect(
    resumed.getByRole("cell", { name: ownKeyName, exact: true }),
  ).toBeVisible();
  await resumed.close();
});

test("an interrupted show-once pending flow reconciles truthfully after reauth", async ({
  context,
  page,
  baseURL,
}) => {
  const owner = await ensureUser(baseURL!, "pend-restore-owner", "member");
  await signInContext(context, baseURL!, owner.username, owner.password);
  await page.goto("/keys");

  // Activation never completes before the session dies.
  await page.route("**/api/api-keys/*/activate", (route) => route.abort());
  await page.getByRole("button", { name: "New key" }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("interrupted-key");
  await page.getByRole("button", { name: "Create key" }).click();
  await expect(
    page.getByText("Copy now. You won’t see it again."),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: /I've stored this key/ }).check();
  await expect(page.getByText(/may not be active/i)).toBeVisible();
  // Only the opaque pending id is in the URL — never secret material.
  await expect(page).toHaveURL(/pend=/);
  expect(page.url()).not.toContain("fsk_");
  // The interruption: the tab is abandoned mid-flow and the session dies.
  // The user comes back to the same task URL in a new tab.
  const resumed = await resumeAfterExpiry(context, page);
  await relogin(resumed, owner.username, owner.password, /\/keys\?/);

  // Truthful reconcile: the secret is NOT recoverable; cancel offered.
  const dialog = resumed.getByRole("dialog", {
    name: "Pending key interrupted-key",
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Pending keys cannot sign in");
  // No show-once secret is re-displayed anywhere.
  await expect(resumed.locator(".secret-value")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel key" }).click();
  await expect(
    resumed.getByRole("cell", { name: "interrupted-key", exact: true }),
  ).toHaveCount(0);
  await resumed.close();
});

test("an old Files link with page cursors in it opens the first files", async ({
  context,
  page,
  baseURL,
}) => {
  const { user } = await seedLibrary(baseURL!, "restore-stale-owner", [
    { name: "stale-solo.txt" },
  ]);
  await signInContext(context, baseURL!, user.username, user.password);
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/files?")) requests.push(request.url());
  });
  await page.goto("/files?cursor=not-a-real-cursor&prev=~,also-not-real");
  await expect(fileItem(page, "stale-solo.txt")).toBeVisible();
  expect(requests.some((url) => url.includes("cursor="))).toBe(false);
  expect(requests.length).toBeLessThanOrEqual(1);
  // The next step in the library leaves them behind.
  await fileItem(page, "stale-solo.txt").getByRole("link").click();
  await expect(viewer(page, "stale-solo.txt")).toBeVisible();
  await expect(page).not.toHaveURL(/cursor=|prev=/);
});

test("a stale Keys cursor falls back to the first page without a loop", async ({
  context,
  page,
  baseURL,
}) => {
  await seedAggregateKeys(baseURL!);
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/api-keys?")) requests.push(request.url());
  });
  await page.goto("/keys?cursor=not-a-real-cursor&prev=~");
  await expect(page.getByRole("button", { name: "Next" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Previous" })).toBeDisabled();
  await expect(page).not.toHaveURL(/cursor=|prev=/);
  expect(requests.length).toBeLessThanOrEqual(3);
});

test("a Keys page past the end says so on a phone and leads back to page one", async ({
  context,
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  const totals = { total: 14, active: 9, pending: 1 };
  await page.route("**/api/api-keys?**", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).searchParams.has("cursor")
        ? { api_keys: [], next_cursor: null, totals }
        : {
            api_keys: [
              {
                id: "browser-key",
                user_id: "browser-owner",
                owner_username: "browser-owner",
                name: "restored-browser-key",
                prefix: "fsk_EXAMPLE",
                last_four: "0000",
                status: "active",
                pending_expires_at: null,
                created_at: "2026-08-04T00:00:00.000Z",
                last_used_at: null,
                expires_at: null,
                revoked_at: null,
              },
            ],
            next_cursor: null,
            totals,
          },
    }),
  );
  await page.goto("/keys?cursor=valid-past-end");
  await expect(
    page.getByText(/This page is empty\. 14 keys total/),
  ).toBeVisible();
  await expect(page.getByText("No API keys")).toHaveCount(0);
  await expect(page).toHaveURL(/cursor=valid-past-end/);
  const recovery = page.getByRole("button", { name: "Back to first page" });
  const box = (await recovery.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);
  await recovery.click();
  await expect(page).not.toHaveURL(/cursor=/);
  await expect(
    page.getByRole("cell", { name: "restored-browser-key", exact: true }),
  ).toBeVisible();
});
