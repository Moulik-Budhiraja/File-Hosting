import { expect, test, type Page } from "@playwright/test";

import {
  LEGACY_TOKEN,
  apiContext,
  createApiKeyFor,
  ensureUser,
  expectFilesOf,
  fileItem,
  fileLink,
  librarySearch,
  uiLogin,
  uploadFile,
  viewer,
} from "./helpers";

// Same-role account replacement: when a different account of the SAME
// role signs in from another tab, every user-scoped surface in the first
// tab — list rows, open details, dialogs, show-once secrets — must be
// discarded with the old identity, not just the role-gated chrome.

/** Settings pages don't name the account, except the account page itself. */
async function expectAccount(
  page: Page,
  username: string,
  role: "Admin" | "Member",
): Promise<void> {
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Account" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Account");
  await expect(page.getByText(username, { exact: true })).toBeVisible();
  await expect(page.getByText(role, { exact: true })).toBeVisible();
}

test("a same-role member login in tab B clears tab A's private file rows and open detail", async ({
  context,
  page,
  baseURL,
}) => {
  const memberA = await ensureUser(baseURL!, "idswap-member-a", "member");
  const memberB = await ensureUser(baseURL!, "idswap-member-b", "member");
  const bearerA = await createApiKeyFor(baseURL!, memberA.id, "idswap-a-key");
  await uploadFile(baseURL!, bearerA, "idswap-a-private.txt", "private");
  const bearerB = await createApiKeyFor(baseURL!, memberB.id, "idswap-b-key");
  await uploadFile(baseURL!, bearerB, "idswap-b-private.txt", "private");

  // Tab A: member A opens their private file.
  await uiLogin(page, memberA.username, memberA.password);
  await page.goto("/files");
  await librarySearch(page).fill("idswap-a-");
  await expect(page).toHaveURL(/q=idswap-a-/u);
  await fileLink(page, "idswap-a-private.txt").click();
  await expect(viewer(page, "idswap-a-private.txt")).toBeVisible();

  // Tab B: a REAL login as a different member — same role, no focus.
  const tabB = await context.newPage();
  await uiLogin(tabB, memberB.username, memberB.password);

  // Tab A adopts B's identity…
  await expectFilesOf(page, "idswap-member-b", 10_000);
  // …and retains NOTHING of A's private data: no row, no open file.
  await expect(page.getByText(/idswap-a-/)).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(new URL(page.url()).search).toBe("");
  // The list reloads for the new identity: B's own private file appears.
  await expect(fileItem(page, "idswap-b-private.txt")).toBeVisible();
  // Back does not bring up what A searched for either.
  await page.goBack();
  await expect(fileItem(page, "idswap-b-private.txt")).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  await expect(librarySearch(page)).toHaveValue("");
  await tabB.close();
});

test("a same-role member login in tab B discards tab A's open show-once API key secret", async ({
  context,
  page,
  baseURL,
}) => {
  const memberA = await ensureUser(baseURL!, "keyswap-member-a", "member");
  const memberB = await ensureUser(baseURL!, "keyswap-member-b", "member");

  // Tab A: member A creates a key and leaves the show-once secret open.
  await uiLogin(page, memberA.username, memberA.password);
  await page.goto("/keys");
  await page.getByRole("button", { name: "New key" }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("keyswap-once");
  await page.getByRole("button", { name: "Create key" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const secret = (await page.locator(".secret-value").innerText()).trim();
  expect(secret).toMatch(/^fsk_/);

  // Tab B: a REAL login as a different member — same role.
  const tabB = await context.newPage();
  await uiLogin(tabB, memberB.username, memberB.password);

  // The show-once secret is gone with A, and tab A now belongs to B.
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByText(secret)).toHaveCount(0);
  await expect(page.getByText("keyswap-once")).toHaveCount(0);
  await expectAccount(page, "keyswap-member-b", "Member");
  await tabB.close();
});

test("a same-role admin login in tab B discards tab A's open show-once temp password", async ({
  context,
  page,
  baseURL,
}) => {
  const adminA = await ensureUser(baseURL!, "resetswap-admin-a", "admin");
  const adminB = await ensureUser(baseURL!, "resetswap-admin-b", "admin");
  const target = await ensureUser(baseURL!, "resetswap-target", "member");

  // Tab A: admin A resets a member's password; the one-time temporary
  // password dialog is open.
  await uiLogin(page, adminA.username, adminA.password);
  await page.goto("/users");
  await page.getByRole("button", { name: target.username }).click();
  await page.getByRole("button", { name: "Reset password" }).click();
  await page
    .getByRole("dialog", { name: `Reset password for ${target.username}?` })
    .getByRole("button", { name: "Reset password" })
    .click();
  await expect(
    page.getByRole("dialog", { name: `Password for ${target.username}` }),
  ).toBeVisible();
  const temp = (await page.locator(".secret-value").innerText()).trim();
  expect(temp.length).toBeGreaterThan(10);

  // Tab B: a REAL login as a different admin — same role.
  const tabB = await context.newPage();
  await uiLogin(tabB, adminB.username, adminB.password);

  // The temporary password is discarded with A's session.
  await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 10_000 });
  await expect(page.getByText(temp)).toHaveCount(0);
  await expectAccount(page, "resetswap-admin-b", "Admin");
  await tabB.close();
});

test("an out-of-band demotion clears privileged file rows, not just the admin nav", async ({
  page,
  baseURL,
}) => {
  const demoted = await ensureUser(baseURL!, "rowswap-demoted-admin", "admin");
  const owner = await ensureUser(baseURL!, "rowswap-private-owner", "member");
  const bearer = await createApiKeyFor(baseURL!, owner.id, "rowswap-owner-key");
  await uploadFile(baseURL!, bearer, "rowswap-owner-private.txt", "private");

  await page.clock.install();
  await uiLogin(page, demoted.username, demoted.password);
  await page.goto("/files");
  // Admins start on everyone's files, the member's private one included.
  await expect(fileItem(page, "rowswap-owner-private.txt")).toBeVisible();
  await page.evaluate(() => {
    window.history.replaceState(
      null,
      "",
      "/files?q=admin-only-query&tag=admin-only-tag&untagged=1&kind=other&visibility=private&scope=mine&cursor=admin-only-cursor&prev=admin-only-prev&sel=admin-only-selection&pend=admin-only-pending&keep=route-state",
    );
  });

  // Demote out of band — no coordinated signal; only the bounded poll.
  const api = await apiContext(baseURL!);
  const demote = await api.patch(`/api/users/${demoted.id}`, {
    data: { role: "member" },
    headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
  });
  expect(demote.status()).toBe(200);
  await api.dispose();

  await page.clock.fastForward(65_000);
  await expect(fileItem(page, "rowswap-owner-private.txt")).toHaveCount(0, {
    timeout: 10_000,
  });
  // The rows loaded under admin privilege are gone with the privilege.
  await expectFilesOf(page, "rowswap-demoted-admin");
  await expect(page.getByText(/rowswap-owner-private\.txt/)).toHaveCount(0);
  await expect(librarySearch(page)).toHaveValue("");
  await expect.poll(() => new URL(page.url()).search).toBe("?keep=route-state");

  // Restore the fixture for reruns.
  const restore = await apiContext(baseURL!);
  await restore.patch(`/api/users/${demoted.id}`, {
    data: { role: "admin" },
    headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
  });
  await restore.dispose();
});

test("a same-role member replacement strips every Files task parameter before the new identity requests or renders", async ({
  context,
  page,
  baseURL,
}) => {
  const memberA = await ensureUser(baseURL!, "urlswap-files-a", "member");
  const memberB = await ensureUser(baseURL!, "urlswap-files-b", "member");
  await uiLogin(page, memberA.username, memberA.password);

  const oldValues = [
    "old-file-query",
    "visibility=private",
    "old-file-cursor",
    "old-file-prev",
    "old-file-selection",
    "old-file-pending",
  ];
  const requestsAfterSwitch: string[] = [];
  let switching = false;
  page.on("request", (request) => {
    if (switching && request.url().includes("/api/files?")) {
      requestsAfterSwitch.push(request.url());
    }
  });
  await page.goto(
    "/files?q=old-file-query&visibility=private&scope=mine&cursor=old-file-cursor&prev=old-file-prev&sel=old-file-selection&pend=old-file-pending&keep=route-state",
  );
  await expect(librarySearch(page)).toHaveValue("old-file-query");

  const tabB = await context.newPage();
  switching = true;
  await uiLogin(tabB, memberB.username, memberB.password);
  await expectFilesOf(page, "urlswap-files-b", 10_000);
  await expect(librarySearch(page)).toHaveValue("");
  await expect.poll(() => new URL(page.url()).search).toBe("?keep=route-state");
  expect(
    requestsAfterSwitch.some((url) =>
      oldValues.some((value) => decodeURIComponent(url).includes(value)),
    ),
  ).toBe(false);
  await tabB.close();
});

test("a same-role admin replacement strips every Keys task parameter before restoration", async ({
  context,
  page,
  baseURL,
}) => {
  const adminA = await ensureUser(baseURL!, "urlswap-keys-a", "admin");
  const adminB = await ensureUser(baseURL!, "urlswap-keys-b", "admin");
  await uiLogin(page, adminA.username, adminA.password);
  await page.goto(
    "/keys?q=old-key-query&visibility=private&scope=mine&cursor=old-key-cursor&prev=old-key-prev&sel=old-key-selection&pend=old-key-pending&keep=route-state",
  );
  await expect(page.getByRole("searchbox")).toHaveValue("old-key-query");

  const tabB = await context.newPage();
  await uiLogin(tabB, adminB.username, adminB.password);
  await expect
    .poll(() => new URL(page.url()).search, { timeout: 10_000 })
    .toBe("?keep=route-state");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Nothing typed by A is left, whether or not B has enough keys to search.
  await expect(page.getByText("old-key-query")).toHaveCount(0);
  const search = page.getByRole("searchbox");
  if ((await search.count()) > 0) await expect(search).toHaveValue("");
  await expectAccount(page, "urlswap-keys-b", "Admin");
  await tabB.close();
});
