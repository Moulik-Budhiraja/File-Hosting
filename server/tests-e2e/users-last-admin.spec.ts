import { expect, test } from "@playwright/test";

import {
  ADMIN,
  LEGACY_TOKEN,
  apiContext,
  ensureUser,
  signInContext,
} from "./helpers";

async function keepOnlyFixtureAdminActive(baseURL: string) {
  const api = await apiContext(baseURL);
  const listing = await api.get("/api/users", {
    headers: { authorization: ["Bearer", LEGACY_TOKEN].join(" ") },
  });
  expect(listing.status()).toBe(200);
  const users = (
    (await listing.json()) as {
      users: Array<{
        id: string;
        username: string;
        role: "admin" | "member";
        active: boolean;
      }>;
    }
  ).users;
  for (const user of users) {
    if (
      user.role === "admin" &&
      user.active &&
      user.username !== ADMIN.username
    ) {
      const response = await api.patch(`/api/users/${user.id}`, {
        data: { active: false },
        headers: { authorization: ["Bearer", LEGACY_TOKEN].join(" ") },
      });
      expect(response.status()).toBe(200);
    }
  }
  await api.dispose();
}

test("the last admin can be neither disabled nor demoted, and is told what to do instead", async ({
  context,
  page,
  baseURL,
}) => {
  await keepOnlyFixtureAdminActive(baseURL!);
  const member = await ensureUser(baseURL!, "detail-active-member", "member");
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto("/users");
  const changes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "PATCH") changes.push(request.url());
  });

  await page.getByRole("button", { name: ADMIN.username }).click();
  const panel = page.getByRole("complementary", { name: ADMIN.username });
  await panel.getByRole("button", { name: "Disable account" }).click();
  const cannotDisable = page.getByRole("dialog", {
    name: `Can't disable ${ADMIN.username}`,
  });
  await expect(cannotDisable).toContainText("is the last active admin");
  await cannotDisable.getByRole("button", { name: "OK" }).click();

  // From the keyboard, focus comes back to the control that was used.
  const demote = panel.getByRole("button", { name: "Member" });
  await demote.focus();
  await page.keyboard.press("Enter");
  const cannotDemote = page.getByRole("dialog", {
    name: `Can't demote ${ADMIN.username}`,
  });
  await expect(cannotDemote).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(cannotDemote).toHaveCount(0);
  await expect(demote).toBeFocused();
  await expect(demote).toHaveAttribute("aria-pressed", "false");

  // The way out leads to the people who could be promoted.
  await page.keyboard.press("Enter");
  await cannotDemote.getByRole("button", { name: "View members" }).click();
  await expect(
    page.getByRole("button", { name: "Members", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: ADMIN.username })).toHaveCount(
    0,
  );
  expect(changes).toEqual([]);

  // Anyone else can be disabled, once it is confirmed.
  await page.getByRole("button", { name: member.username }).click();
  await page.getByRole("button", { name: "Disable account" }).click();
  const confirm = page.getByRole("dialog", {
    name: `Disable ${member.username}?`,
  });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  expect(changes).toEqual([]);

  // The server holds the same line for a request that skips the page.
  const direct = await context.request.get("/api/auth/me");
  const { user } = (await direct.json()) as { user: { id: string } };
  const refused = await context.request.patch(`/api/users/${user.id}`, {
    data: { role: "member" },
    headers: { origin: baseURL! },
  });
  expect(refused.status()).toBe(409);
});

test("on a phone a person opens as a sheet with the same protection", async ({
  context,
  page,
  baseURL,
}) => {
  await keepOnlyFixtureAdminActive(baseURL!);
  const member = await ensureUser(baseURL!, "mobile-active-member", "member");
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/users");

  await page.getByRole("button", { name: ADMIN.username }).click();
  await page
    .getByRole("dialog", { name: ADMIN.username, exact: true })
    .getByRole("button", { name: "Disable account" })
    .click();
  const conflict = page.getByRole("dialog", {
    name: `Can't disable ${ADMIN.username}`,
  });
  await expect(conflict).toBeVisible();
  await conflict.getByRole("button", { name: "OK" }).click();
  await page
    .getByRole("dialog", { name: ADMIN.username, exact: true })
    .getByRole("button", { name: "Close" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: member.username }).click();
  const sheet = page.getByRole("dialog", {
    name: member.username,
    exact: true,
  });
  await sheet.getByRole("button", { name: "Disable account" }).click();
  await page
    .getByRole("dialog", { name: `Disable ${member.username}?` })
    .getByRole("button", { name: "Disable account" })
    .click();
  await expect(page.getByText("Account disabled.")).toBeVisible();
  // The sheet makes room for the row it changed.
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: new RegExp(member.username, "u") }),
  ).toContainText("disabled");
});
