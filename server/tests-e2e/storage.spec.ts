import { expect, test, type Page } from "@playwright/test";

import {
  ADMIN,
  apiContext,
  ensureUser,
  LEGACY_TOKEN,
  signInContext,
  uploadFile,
} from "./helpers";

// Storage shows what the server measures. Old numbers are kept when it can't
// be reached, but they never pass for new ones.

interface System {
  version: string;
  storage: {
    free_bytes: number;
    volume_total_bytes: number;
    volume_used_bytes: number;
  };
  transfers: Array<{
    direction: "upload" | "download";
    name: string;
    bytes: number;
    total_bytes: number | null;
    started_at: string;
  }>;
  config: { min_free_bytes: number; max_upload_bytes: number };
}

async function openStorage(page: Page, baseURL: string): Promise<void> {
  await signInContext(page.context(), baseURL, ADMIN.username, ADMIN.password);
  await page.goto("/system");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Storage");
}

const space = (page: Page) => page.getByRole("region", { name: "Space" });

/** "18.2 GB" and its like, in bytes. */
function toBytes(text: string): number {
  const [amount, unit] = text.split(" ") as [string, string];
  return Number(amount) * 1024 ** ["B", "KB", "MB", "GB", "TB"].indexOf(unit);
}

test("the numbers are the server's own", async ({ page, baseURL }) => {
  await uploadFile(
    baseURL!,
    LEGACY_TOKEN,
    "storage-weight.bin",
    "private",
    Buffer.alloc(3 * 1024 * 1024, 7),
    "application/octet-stream",
    ["Heavy storage"],
  );
  await openStorage(page, baseURL!);
  const api = await apiContext(baseURL!);
  const headers = { authorization: `Bearer ${LEGACY_TOKEN}` };
  const system = (await (
    await api.get("/api/system", { headers })
  ).json()) as System;
  const { storage, version } = system;
  await api.dispose();

  const text = await space(page).innerText();
  const [, free] = /^(\S+ \S+)\s+free$/mu.exec(text)!;
  const [, taken, total] = /^(.+) of (.+) used$/mu.exec(text)!;
  expect(toBytes(free!) / storage.free_bytes).toBeCloseTo(1, 1);
  expect(toBytes(taken!) / storage.volume_used_bytes).toBeCloseTo(1, 1);
  expect(toBytes(total!) / storage.volume_total_bytes).toBeCloseTo(1, 1);
  const used = Number(
    /^(\d+)% used$/u.exec(
      (await space(page).getByRole("img").getAttribute("aria-label")) ?? "",
    )?.[1],
  );
  expect(
    Math.abs(
      used - (100 * storage.volume_used_bytes) / storage.volume_total_bytes,
    ),
  ).toBeLessThanOrEqual(1.5);

  const tags = page.getByRole("region", { name: /of files, by tag$/u });
  await expect(tags.getByRole("listitem").first()).toContainText(
    "Heavy storage",
  );
  await expect(tags.getByRole("listitem").first()).toContainText("3.0 MB");

  const server = page.getByRole("region", { name: "Server" });
  await expect(server).toContainText(version);
  await expect(server).toContainText("Largest upload allowed");
  // Read only: nothing here changes the server.
  await expect(page.getByRole("textbox")).toHaveCount(0);
});

test("a full disk is announced, and numbers that can't be refreshed say so", async ({
  page,
  baseURL,
}) => {
  let answer: "low" | "offline" | "real" = "real";
  let running = 0;
  let overlapped = false;
  await page.route("**/api/system", async (route) => {
    running += 1;
    overlapped ||= running > 1;
    // Slower than it is asked for again, if anyone did not wait.
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (answer === "offline") {
      await route.fulfill({
        status: 503,
        json: { error: { code: "offline", message: "offline" } },
      });
    } else {
      const response = await route.fetch();
      const body = (await response.json()) as System;
      if (answer === "low") {
        body.storage.free_bytes = body.config.min_free_bytes - 1;
        body.transfers = [
          {
            direction: "upload",
            name: "moving-now.mov",
            bytes: 1024 * 1024,
            total_bytes: 4 * 1024 * 1024,
            started_at: new Date().toISOString(),
          },
        ];
      }
      await route.fulfill({ response, json: body });
    }
    running -= 1;
  });
  await openStorage(page, baseURL!);
  await expect(page.getByText(/New uploads are refused/u)).toHaveCount(0);

  answer = "low";
  const wait = { timeout: 10_000 };
  await expect(
    page.getByText(/ is free\. New uploads are refused\./u),
  ).toBeVisible(wait);
  const moving = page.getByRole("region", { name: "Transferring now" });
  await expect(moving).toContainText("moving-now.mov");
  await expect(moving).toContainText("1.0 of 4.0 MB");

  // The last numbers stay, marked. A transfer that may be over does not.
  answer = "offline";
  const stale = page
    .getByRole("status")
    .filter({ hasText: "showing the last known numbers" });
  await expect(stale).toBeVisible(wait);
  await expect(space(page)).toContainText(/ of .+ used/u);
  await expect(moving).toHaveCount(0);

  answer = "real";
  await stale.getByRole("button", { name: "Retry" }).click();
  await expect(stale).toHaveCount(0, wait);
  await expect(page.getByText(/New uploads are refused/u)).toHaveCount(0);
  expect(overlapped).toBe(false);
});

test("a tab nobody looks at stops asking", async ({ page, baseURL }) => {
  await openStorage(page, baseURL!);
  let asked = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/system") asked += 1;
  });
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(500);
  asked = 0;
  await page.waitForTimeout(5_600);
  expect(asked).toBe(0);
});

test("the old addresses lead to the new pages, and members are turned away", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.goto("/overview");
  await expect(page).toHaveURL(/\/system$/u);
  await expect(space(page)).toBeVisible();
  await page.goto("/more");
  await expect(page).toHaveURL(/\/account$/u);
  await page.goto("/");
  await expect(page).toHaveURL(/\/files$/u);

  const member = await ensureUser(baseURL!, "storage-member", "member");
  await context.clearCookies();
  await signInContext(context, baseURL!, member.username, member.password);
  for (const route of ["/system", "/users"]) {
    const refused: number[] = [];
    page.on("response", (response) => {
      if (response.status() === 403) refused.push(response.status());
    });
    await page.goto(route);
    await expect(page.getByText("Admin account required.")).toBeVisible();
    const settings = page.getByRole("navigation", { name: "Settings" });
    await expect(
      settings.getByRole("link", { name: "API keys" }),
    ).toBeVisible();
    for (const name of ["People", "Storage"])
      await expect(settings.getByRole("link", { name })).toHaveCount(0);
    // It is not only hidden. Nothing about it is in the page or asked for.
    expect(refused).toEqual([]);
    const html = await (await context.request.get(route)).text();
    expect(html).not.toContain("volume_total_bytes");
    expect(html).not.toContain(ADMIN.username);
  }
  await page.getByRole("link", { name: "Go back" }).click();
  await expect(page).toHaveURL(/\/files$/u);
});
