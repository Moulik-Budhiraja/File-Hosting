import { expect, test } from "@playwright/test";

import {
  ADMIN,
  ensureUser,
  expectFilesOf,
  signInContext,
  uiLogin,
} from "./helpers";

test("a failed logout keeps the session, shows an error, and a retry signs out", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto("/account");
  await expect(page.getByText(ADMIN.username, { exact: true })).toBeVisible();

  // Sever the logout endpoint only.
  await page.route("**/api/auth/logout", (route) => route.abort());
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(
    page.getByText(/couldn't sign out\. you are still signed in/i),
  ).toBeVisible();
  // Never claims signed out; the session is genuinely still alive.
  await page.reload();
  await expect(page.getByText(ADMIN.username, { exact: true })).toBeVisible();

  // Restore the network and retry — true success this time.
  await page.unroute("**/api/auth/logout");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/login/);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("a session lasts seven days at most", async ({ context, baseURL }) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  const me = await context.request.get(`${baseURL}/api/auth/me`);
  expect(me.status()).toBe(200);
  const contract = (await me.json()) as {
    session: { created_at: string; expires_at: string };
  };
  expect(
    Date.parse(contract.session.expires_at) -
      Date.parse(contract.session.created_at),
  ).toBe(7 * 24 * 60 * 60 * 1000);
});

test("a real different-account login in tab B replaces tab A's identity without focus or injection", async ({
  context,
  page,
  baseURL,
}) => {
  const tabAdmin = await ensureUser(baseURL!, "twotab-admin", "admin");
  const tabMember = await ensureUser(baseURL!, "twotab-member", "member");

  // Tab A: a real login through the real form, then the admin console.
  await uiLogin(page, tabAdmin.username, tabAdmin.password);
  await page.goto("/system");
  await expect(page.getByRole("link", { name: "People" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Space" })).toBeVisible();

  // Track whether tab A keeps issuing admin fetches after the switch.
  const adminRequests: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === "/api/users" || pathname === "/api/system") {
      adminRequests.push(request.url());
    }
  });

  // Tab B: the same browser performs a REAL login as a different account.
  // No storage events are dispatched manually and tab A is never focused.
  const tabB = await context.newPage();
  await uiLogin(tabB, tabMember.username, tabMember.password);

  // Tab A must drop the admin shell on the published session change alone.
  await expect(page.getByRole("link", { name: "People" })).toHaveCount(0, {
    timeout: 10_000,
  });
  await expect(page.getByText("Admin account required.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Space" })).toHaveCount(0);

  // And no further admin fetches fire from tab A, not even the storage
  // numbers, which refresh every five seconds for an admin.
  const requestsAtFlip = adminRequests.length;
  await page.waitForTimeout(5_500);
  expect(adminRequests.length).toBe(requestsAtFlip);
  await page.getByRole("link", { name: "Go back" }).click();
  await expectFilesOf(page, tabMember.username);
  await tabB.close();
});

test("a real admin→member demotion reaches an unfocused tab via bounded polling", async ({
  page,
  baseURL,
}) => {
  const demoted = await ensureUser(baseURL!, "poll-demoted-admin", "admin");
  // Install a controllable clock BEFORE the app loads so the low-frequency
  // poll can be advanced without focus, storage, or broadcast events.
  await page.clock.install();
  await uiLogin(page, demoted.username, demoted.password);
  await page.goto("/users");
  await expect(page.getByRole("link", { name: "People" })).toBeVisible();

  // Demote out of band — no coordinated app flow publishes any signal.
  const api = await (await import("./helpers")).apiContext(baseURL!);
  const demote = await api.patch(`/api/users/${demoted.id}`, {
    data: { role: "member" },
    headers: { authorization: `Bearer ${"e2e-synthetic-service-token"}` },
  });
  expect(demote.status()).toBe(200);
  await api.dispose();

  // One poll interval later the stale admin shell is gone.
  await page.clock.fastForward(65_000);
  await expect(page.getByRole("link", { name: "People" })).toHaveCount(0, {
    timeout: 10_000,
  });
  await expect(page.getByText("Admin account required.")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);

  // Restore the fixture for reruns.
  const restore = await (await import("./helpers")).apiContext(baseURL!);
  await restore.patch(`/api/users/${demoted.id}`, {
    data: { role: "admin" },
    headers: { authorization: `Bearer ${"e2e-synthetic-service-token"}` },
  });
  await restore.dispose();
});

test("a failed background identity refresh keeps the UI with a stale notice instead of a fallback", async ({
  page,
  baseURL,
}) => {
  const staleMember = await ensureUser(baseURL!, "stale-member", "member");
  await page.clock.install();
  await uiLogin(page, staleMember.username, staleMember.password);
  await page.goto("/files");
  await expectFilesOf(page, "stale-member");

  // Break only the identity endpoint, then force a background poll.
  await page.route("**/api/auth/me?*", (route) => route.abort());
  await page.clock.fastForward(65_000);

  await expect(page.getByText(/couldn't be refreshed/i)).toBeVisible({
    timeout: 10_000,
  });
  // The working UI is retained — no full-page fallback.
  await expectFilesOf(page, "stale-member");
  await expect(page.getByText(/couldn't load your session/i)).toHaveCount(0);

  // Retry restores a clean state.
  await page.unroute("**/api/auth/me?*");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText(/couldn't be refreshed/i)).toHaveCount(0);
});

test("password change rotates the current session, revokes the others, and accepts the new password", async ({
  browser,
  context,
  page,
  baseURL,
}) => {
  const changer = await ensureUser(baseURL!, "pwchange-member", "member");
  await signInContext(context, baseURL!, changer.username, changer.password);
  const otherContext = await browser.newContext();
  const newContext = await browser.newContext();
  try {
    await signInContext(
      otherContext,
      baseURL!,
      changer.username,
      changer.password,
    );
    await page.goto("/account");
    const newPassword = "rotated-fixture-password-12+";
    await page.getByLabel("Current password").fill(changer.password);
    await page.getByLabel("New password", { exact: true }).fill(newPassword);
    await page.getByLabel("New password again").fill(newPassword);
    await page.getByRole("button", { name: "Change password" }).click();

    await expect(
      page.getByText("Password changed. Other sessions were signed out."),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/account/);
    expect((await context.request.get(`${baseURL}/api/auth/me`)).status()).toBe(
      200,
    );
    expect(
      (await otherContext.request.get(`${baseURL}/api/auth/me`)).status(),
    ).toBe(401);

    await signInContext(newContext, baseURL!, changer.username, newPassword);
    expect(
      (await newContext.request.get(`${baseURL}/api/auth/me`)).status(),
    ).toBe(200);
  } finally {
    await otherContext.close();
    await newContext.close();
  }
});

test("restricted storage and a missing BroadcastChannel degrade without breaking login", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const deny = () => {
      throw new DOMException("denied", "SecurityError");
    };
    Storage.prototype.getItem = deny;
    Storage.prototype.setItem = deny;
    Storage.prototype.removeItem = deny;
    // Some environments ship no BroadcastChannel at all.
    (window as unknown as Record<string, unknown>).BroadcastChannel = undefined;
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.goto(`${baseURL}/login?expired=1`);
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(page.getByText("Session expired.")).toBeVisible();

  // A full real login still works: the session-change publish degrades
  // silently instead of crashing the success path.
  await uiLogin(page, ADMIN.username, ADMIN.password);
  await page.goto(`${baseURL}/files`);
  await expectFilesOf(page, ADMIN.username);
  expect(errors).toEqual([]);
  await context.close();
});
