import {
  expect,
  request as playwrightRequest,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";

export const ADMIN = {
  username: "e2e-admin",
  password: "e2e-admin-password-longer-than-12",
};

export const LEGACY_TOKEN = "e2e-synthetic-service-token";

let ipCounter = 0;

/** Legacy synthetic client input. It is intentionally untrusted and ignored
 * unless the separately configured ingress proof is present. */
export function nextAddress(): string {
  ipCounter += 1;
  return `10.66.${Math.floor(ipCounter / 200)}.${(ipCounter % 200) + 1}`;
}

export async function apiContext(baseURL: string): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL });
}

export async function apiLoginToken(
  api: APIRequestContext,
  baseURL: string,
  username: string,
  password: string,
): Promise<string> {
  const response = await api.post("/api/auth/login", {
    data: { username, password },
    headers: { origin: baseURL, "x-real-ip": nextAddress() },
  });
  expect(response.status(), "api login should succeed").toBe(200);
  const setCookie = response.headers()["set-cookie"] ?? "";
  const match = /fs_session=([^;]+)/u.exec(setCookie);
  if (!match) throw new Error("no session cookie in login response");
  return decodeURIComponent(match[1]!);
}

export async function signInContext(
  context: BrowserContext,
  baseURL: string,
  username: string,
  password: string,
): Promise<void> {
  const api = await apiContext(baseURL);
  const token = await apiLoginToken(api, baseURL, username, password);
  await context.addCookies([
    {
      name: "fs_session",
      value: encodeURIComponent(token),
      url: baseURL,
      httpOnly: true,
      sameSite: "Strict",
    },
  ]);
  // The session marker mirrors what the login page sets in a real flow.
  await context.addInitScript(() => {
    try {
      window.localStorage.setItem("fs.session-active", "1");
    } catch {
      // Restricted-storage tests override storage anyway.
    }
  });
  await api.dispose();
}

/** Real login through the actual /login form — the flow under test for
 * cross-tab propagation. The synthetic address remains untrusted input. */
export async function uiLogin(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  const address = nextAddress();
  await page.route("**/api/auth/login", (route) =>
    route.continue({
      headers: { ...route.request().headers(), "x-real-ip": address },
    }),
  );
  await page.goto("/login");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.unroute("**/api/auth/login");
}

export interface SeededUser {
  id: string;
  username: string;
  password: string;
}

export async function ensureUser(
  baseURL: string,
  username: string,
  role: "admin" | "member",
): Promise<SeededUser> {
  const api = await apiContext(baseURL);
  const password = `${username}-fixture-password-12+`;
  const response = await api.post("/api/users", {
    data: { username, password, role },
    headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
  });
  let id: string;
  if (response.status() === 201) {
    id = ((await response.json()) as { user: { id: string } }).user.id;
  } else if (response.status() === 409) {
    const list = await api.get("/api/users", {
      headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
    });
    const users = (
      (await list.json()) as {
        users: Array<{ id: string; username: string }>;
      }
    ).users;
    id = users.find((user) => user.username === username)!.id;
  } else {
    throw new Error(`ensureUser ${username}: ${response.status()}`);
  }
  await api.dispose();
  return { id, username, password };
}

export async function createApiKeyFor(
  baseURL: string,
  userId: string,
  name: string,
): Promise<string> {
  const api = await apiContext(baseURL);
  const response = await api.post("/api/api-keys", {
    data: { name, user_id: userId },
    headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
  });
  expect(response.status()).toBe(201);
  const secret = (
    (await response.json()) as {
      api_key: { secret: string };
    }
  ).api_key.secret;
  await api.dispose();
  return secret;
}

// Idempotent >100-row aggregate key seed shared by the search/pager and
// task-restoration specs: one needle key created first, then 12 owners × 9
// newer keys so newest-first pagination buries the needle beyond page one.
let aggregateSeeded = false;

async function existingKeyNames(
  baseURL: string,
  userId: string,
): Promise<Set<string>> {
  const api = await apiContext(baseURL);
  const listing = await api.get(`/api/api-keys?user_id=${userId}`, {
    headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
  });
  const names = new Set(
    (
      (await listing.json()) as { api_keys: Array<{ name: string }> }
    ).api_keys.map((key) => key.name),
  );
  await api.dispose();
  return names;
}

export async function seedAggregateKeys(baseURL: string): Promise<void> {
  if (aggregateSeeded) return;
  const needleOwner = await ensureUser(baseURL, "needle-owner", "member");
  const needleExisting = await existingKeyNames(baseURL, needleOwner.id);
  if (!needleExisting.has("needle-buried-key")) {
    await createApiKeyFor(baseURL, needleOwner.id, "needle-buried-key");
  }
  for (let owner = 0; owner < 12; owner += 1) {
    const user = await ensureUser(baseURL, `pager-owner-${owner}`, "member");
    const existing = await existingKeyNames(baseURL, user.id);
    for (let key = 0; key < 9; key += 1) {
      const name = `pager-noise-${owner}-${key}`;
      if (existing.has(name)) continue;
      await createApiKeyFor(baseURL, user.id, name);
    }
  }
  aggregateSeeded = true;
}

export async function uploadFile(
  baseURL: string,
  bearer: string,
  name: string,
  visibility: "public" | "protected" | "private",
  content: string | Buffer = "synthetic-bytes",
  contentType = "text/plain",
  tags: string[] = [],
): Promise<{ id: string }> {
  const api = await apiContext(baseURL);
  const params = new URLSearchParams({ name, visibility });
  for (const tag of tags) params.append("tag", tag);
  const response = await api.post(`/api/files?${params.toString()}`, {
    data: content,
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": contentType,
    },
  });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { id: string };
  await api.dispose();
  return body;
}

export interface FileRecord {
  id: string;
  name: string;
  visibility: "public" | "protected" | "private";
  tags: string[];
  owner_id: string | null;
  size: number;
  mime_type: string;
  sha256: string;
  stored_image?: { width: number; height: number } | null;
}

/** What the server holds for a file. Null once it is deleted. */
export async function fileRecord(
  baseURL: string,
  id: string,
): Promise<FileRecord | null> {
  const api = await apiContext(baseURL);
  const response = await api.get(`/api/files/${id}`, {
    headers: { authorization: `Bearer ${LEGACY_TOKEN}` },
  });
  const record = response.ok() ? ((await response.json()) as FileRecord) : null;
  expect(record !== null || response.status() === 404).toBe(true);
  await api.dispose();
  return record;
}

export interface SeededFile {
  name: string;
  visibility?: "public" | "protected" | "private";
  content?: string | Buffer;
  type?: string;
  tags?: string[];
}

/**
 * A member with files of their own. Members start on their own files, so what
 * other specs upload never shows up here. The last file given is the newest.
 * Playwright runs a file's setup again after a failure, so what is already
 * there is kept.
 */
export async function seedLibrary(
  baseURL: string,
  username: string,
  files: SeededFile[],
): Promise<{ user: SeededUser; bearer: string; ids: Record<string, string> }> {
  const user = await ensureUser(baseURL, username, "member");
  const bearer = await renewApiKey(baseURL, user.id, `${username}-key`);
  const api = await apiContext(baseURL);
  const listing = await api.get("/api/files?owner=me&limit=200", {
    headers: { authorization: `Bearer ${bearer}` },
  });
  expect(listing.status()).toBe(200);
  const { items } = (await listing.json()) as { items: FileRecord[] };
  await api.dispose();
  const ids = Object.fromEntries(items.map(({ name, id }) => [name, id]));
  for (const file of files)
    ids[file.name] ??= (
      await uploadFile(
        baseURL,
        bearer,
        file.name,
        file.visibility ?? "public",
        file.content,
        file.type,
        file.tags,
      )
    ).id;
  return { user, bearer, ids };
}

/** A key of this name, in place of any earlier one. People can hold ten. */
async function renewApiKey(
  baseURL: string,
  userId: string,
  name: string,
): Promise<string> {
  const api = await apiContext(baseURL);
  const headers = { authorization: `Bearer ${LEGACY_TOKEN}` };
  const listing = await api.get(`/api/api-keys?user_id=${userId}`, { headers });
  const { api_keys: keys } = (await listing.json()) as {
    api_keys: Array<{ id: string; name: string; revoked_at: string | null }>;
  };
  for (const key of keys)
    if (key.name === name && !key.revoked_at)
      await api.delete(`/api/api-keys/${key.id}`, { headers });
  await api.dispose();
  return createApiKeyFor(baseURL, userId, name);
}

/** Every file in the library, in either layout. */
export function fileItems(page: Page): Locator {
  return page.getByRole("main").getByRole("listitem");
}

export function fileItem(page: Page, name: string): Locator {
  return fileItems(page).filter({
    has: page.getByTitle(name, { exact: true }),
  });
}

export function fileLink(page: Page, name: string): Locator {
  return fileItem(page, name).getByRole("link");
}

/** The opened file. */
export function viewer(page: Page, name: string): Locator {
  return page.getByRole("dialog", { name, exact: true });
}

export function librarySearch(page: Page): Locator {
  return page.getByRole("searchbox", { name: "Search names and tags" });
}

/** The round initial at the top, which leads to the settings. */
export function accountLink(page: Page): Locator {
  return page.getByRole("link", { name: "Settings", exact: true });
}

/** A page at the top: Files or Tags. */
export function mainLink(page: Page, name: "Files" | "Tags"): Locator {
  return page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name });
}

/** Changes something in the view and filter panel, and closes it again. */
export async function inFilters(
  page: Page,
  change: (panel: Locator) => Promise<void>,
): Promise<void> {
  await page.getByRole("button", { name: "View and filter" }).click();
  const panel = page.getByRole("dialog", { name: "View and filter" });
  await change(panel);
  if (await panel.isVisible()) await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
}

/** What the opened file says about itself, in the panel beside it. */
export async function details(page: Page): Promise<Locator> {
  const panel = page.getByRole("region", { name: "File details" });
  if (!(await panel.isVisible()))
    await page.getByRole("button", { name: "Details" }).click();
  await expect(panel).toBeVisible();
  return panel;
}

/** The files page belongs to this account. */
export async function expectFilesOf(
  page: Page,
  username: string,
  timeout?: number,
): Promise<void> {
  await expect(accountLink(page)).toHaveAttribute(
    "title",
    `Signed in as ${username}`,
    { timeout },
  );
}

export function selected(page: Page): string | null {
  return new URL(page.url()).searchParams.get("sel");
}

/** The page fits its window, and no control is pushed past either side. */
export async function expectNoSidewaysScroll(
  page: Page,
  label: string,
): Promise<void> {
  const problems = () =>
    page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const found: string[] = [];
      for (const element of [document.documentElement, document.body])
        if (element.scrollWidth > width)
          found.push(`${element.tagName} is ${element.scrollWidth} wide`);
      // What a parent cuts short or scrolls by itself doesn't stick out.
      const contained = (element: Element | null): boolean => {
        if (element === null || element === document.body) return false;
        const box = element.getBoundingClientRect();
        const cuts = getComputedStyle(element).overflowX !== "visible";
        return (
          (cuts && box.left >= -0.5 && box.right <= width + 0.5) ||
          contained(element.parentElement)
        );
      };
      const controls = "a[href], button, input, summary, h1, [role=dialog]";
      for (const element of document.querySelectorAll(controls)) {
        if (!element.checkVisibility({ visibilityProperty: true })) continue;
        const box = element.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) continue;
        if (box.left >= -0.5 && box.right <= width + 0.5) continue;
        if (contained(element.parentElement)) continue;
        const name =
          element.getAttribute("aria-label") ??
          element.textContent?.trim().slice(0, 40);
        found.push(
          `${element.tagName} "${name}" from ${box.left} to ${box.right}`,
        );
      }
      return found;
    });
  await expect
    .poll(problems, { message: `${label} fits its window`, timeout: 5_000 })
    .toEqual([]);
}
