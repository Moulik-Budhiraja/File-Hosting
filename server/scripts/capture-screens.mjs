// Takes pictures of every screen in the real standalone production build, on a
// computer and a phone, light and dark, with made-up accounts and files only.
//
//   npm run build
//   node scripts/capture-screens.mjs /path/to/output-dir
//
// Secrets that are shown once are replaced before a picture is taken.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { chromium } from "@playwright/test";

import { madeUpPicture } from "./made-up-pictures.mjs";

const outDir = process.argv[2];
if (!outDir) {
  console.error("usage: node scripts/capture-screens.mjs <output-dir>");
  process.exit(1);
}
await mkdir(outDir, { recursive: true });

const serverRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const PORT = Number(process.env.CAPTURE_PORT ?? 3957);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "capture-synthetic-service-token";
const ADMIN = { username: "robin", password: "robin-fixture-password-12+" };

const dataDir = mkdtempSync(path.join(os.tmpdir(), "fs-capture-"));
const env = {
  ...process.env,
  NODE_ENV: "production",
  HOSTNAME: "127.0.0.1",
  PORT: String(PORT),
  FS_TOKEN: TOKEN,
  FS_PUBLIC_URL: BASE,
  FS_MIN_FREE_BYTES: "1024",
  DATABASE_URL: `file:${path.join(dataDir, "files.db")}`,
  FS_STORAGE_DIR: path.join(dataDir, "objects"),
};
const children = [
  spawn(
    process.execPath,
    [path.join(serverRoot, ".next", "standalone", "start.js")],
    {
      stdio: "ignore",
      env: {
        ...env,
        FS_BOOTSTRAP_USERNAME: ADMIN.username,
        FS_BOOTSTRAP_PASSWORD: ADMIN.password,
      },
    },
  ),
  spawn(
    process.execPath,
    [
      path.join(
        serverRoot,
        ".next",
        "standalone",
        "image-derivative-worker.cjs",
      ),
    ],
    { stdio: "ignore", env },
  ),
];

/** @type {import("@playwright/test").Browser | undefined} */
let browser;
async function stop() {
  await browser?.close().catch(() => undefined);
  await Promise.all(
    children.map(
      (child) =>
        new Promise((resolve) => {
          if (child.exitCode !== null) return resolve(undefined);
          child.once("exit", resolve);
          child.kill("SIGTERM");
        }),
    ),
  );
  rmSync(dataDir, { recursive: true, force: true });
}

async function waitFor(what, ready) {
  for (let attempt = 0; attempt < 240; attempt += 1) {
    if (await ready().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`gave up waiting for ${what}`);
}

/** Calls the API with the service token, or with a session's cookie. */
async function api(pathname, { method = "GET", body, type, cookie } = {}) {
  const response = await fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      origin: BASE,
      ...(cookie ? { cookie } : { authorization: `Bearer ${TOKEN}` }),
      ...(body === undefined
        ? {}
        : { "content-type": type ?? "application/json" }),
    },
    body: body === undefined || type ? body : JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error(`${method} ${pathname}: ${response.status}`);
  return response;
}

async function signIn({ username, password }) {
  const response = await api("/api/auth/login", {
    method: "POST",
    body: { username, password },
  });
  const cookie = /fs_session=[^;]+/u.exec(
    response.headers.get("set-cookie") ?? "",
  )?.[0];
  if (!cookie) throw new Error("sign-in gave no session");
  return cookie;
}

/** Fills the library and returns the ids of what the pictures need. */
async function seed(cookie) {
  for (const [username, role] of [
    ["sam", "admin"],
    ["priya", "member"],
    ["intern-2025", "member"],
  ])
    await api("/api/users", {
      method: "POST",
      body: { username, password: `${username}-fixture-password-12+`, role },
    });
  const { users } = await (await api("/api/users")).json();
  const idOf = (name) => users.find((user) => user.username === name).id;
  await api(`/api/users/${idOf("intern-2025")}`, {
    method: "PATCH",
    body: { active: false },
  });
  for (const [owner, name] of [
    [ADMIN.username, "laptop"],
    [ADMIN.username, "backup job"],
    ["priya", "phone uploads"],
  ])
    await api("/api/api-keys", {
      method: "POST",
      body: { name, user_id: idOf(owner) },
    });

  const fixture = (name) =>
    readFile(path.join(serverRoot, "test-fixtures/og-design-inputs-v2", name));
  const landscape = await fixture("source-01-image-landscape.jpg");
  const portrait = await fixture("source-02-image-portrait.png");
  const pdf = await fixture("source-05-pdf.pdf");
  const audio = await fixture("source-09-audio-artwork.mp3");
  const ids = {};
  const files = [
    [
      "runbook.md",
      "text/markdown",
      "# Runbook\n\nHow to restart it.\n",
      "docs",
    ],
    ["theme-song.mp3", "audio/mpeg", audio, "studio"],
    ["launch-plan.pdf", "application/pdf", pdf, "docs"],
    ["settings.json", "application/json", '{ "theme": "system" }\n', "docs"],
    ...Array.from({ length: 7 }, (_, index) => [
      `coast-${index + 1}.jpg`,
      "image/jpeg",
      landscape,
      "coast-trip",
    ]),
    ["portrait.png", "image/png", portrait],
    [
      "notes-from-the-very-long-planning-meeting-on-friday.txt",
      "text/plain",
      "Everything we agreed on.\n",
    ],
  ];
  for (const [screen, tag] of [
    ["phone", "tidewater-phone"],
    ["report", "tidewater-redesign"],
    ["places", "tidewater-redesign"],
    ["today", "tidewater-redesign"],
  ])
    for (const age of ["before", "after"])
      for (const look of ["light", "dark"])
        files.push([
          `${age}-${screen}-${look}.png`,
          "image/png",
          await madeUpPicture(screen, age, look),
          tag,
        ]);
  for (const [index, [name, type, body, tag]] of files.entries()) {
    const params = new URLSearchParams({
      name,
      // Everyone may open the pictures that are shown as a shared link.
      visibility: tag?.startsWith("tidewater")
        ? "public"
        : ["public", "public", "protected", "private"][index % 4],
    });
    if (tag) params.set("tag", tag);
    const stored = await api(`/api/files?${params.toString()}`, {
      method: "POST",
      cookie,
      type,
      body,
    });
    ids[name] = (await stored.json()).id;
  }
  await waitFor("the thumbnails", async () => {
    const { items } = await (
      await api("/api/files?kind=image", { cookie })
    ).json();
    return items.every((file) => file.stored_image);
  });
  return ids;
}

async function hideSecrets(page) {
  await page.locator(".secret-value").waitFor();
  await page.locator(".secret-value").evaluate((element) => {
    element.textContent = "EXAMPLE-not-a-real-secret";
  });
}

/** Every picture: its name, who sees it, and how to get there. */
function screens(ids, phone) {
  const dialog = (page) => page.getByRole("dialog").first().waitFor();
  const button = (page, name) =>
    page.getByRole("button", { name, exact: true }).first();
  const comparison = (screen) =>
    `/${ids[`after-${screen}-light.png`]}?before=${ids[`before-${screen}-light.png`]}`;
  return [
    ["sign-in", null, (page) => page.goto("/login?expired=1")],
    [
      "sign-in-refused",
      null,
      async (page) => {
        await page.goto("/login");
        await page.getByLabel("Username").fill("nobody");
        await page.getByLabel("Password").fill("wrong password fixture");
        await button(page, "Sign in").click();
        await page.getByText("Username or password is incorrect.").waitFor();
      },
    ],
    ["shared-picture", null, (page) => page.goto(`/${ids["coast-1.jpg"]}`)],
    ["shared-comparison", null, (page) => page.goto(comparison("today"))],
    ["shared-side-by-side", null, (page) => page.goto(comparison("report"))],
    ["shared-document", null, (page) => page.goto(`/${ids["runbook.md"]}`)],
    ["shared-song", null, (page) => page.goto(`/${ids["theme-song.mp3"]}`)],
    ["missing-link", null, (page) => page.goto("/zzzzzz9")],
    ["files", "admin", (page) => page.goto("/files")],
    [
      "files-tag",
      "admin",
      (page) => page.goto("/files?tag=tidewater-redesign"),
    ],
    ["tags", "admin", (page) => page.goto("/tags")],
    ["files-search", "admin", (page) => page.goto("/files?q=tide")],
    ["files-none", "admin", (page) => page.goto("/files?q=nowhere")],
    [
      "files-selected",
      "admin",
      async (page) => {
        await page.goto("/files?tag=tidewater-redesign");
        if (phone) {
          await button(page, "View and filter").tap();
          await button(page, "Select files").tap();
        }
        const tiles = page.locator(".tile[data-set]");
        for (const at of [0, 1])
          if (phone) await tiles.nth(at).tap();
          else await tiles.nth(at).click({ modifiers: ["ControlOrMeta"] });
      },
    ],
    [
      "files-filter",
      "admin",
      async (page) => {
        await page.goto("/files");
        await button(page, "View and filter").click();
      },
    ],
    [
      "files-list",
      "admin",
      async (page) => {
        await page.goto("/files");
        await button(page, "View and filter").click();
        await page.getByRole("radio", { name: "List" }).click();
        await page.keyboard.press("Escape");
      },
    ],
    [
      "file-compared",
      "admin",
      (page) => page.goto(`/files?sel=${ids["after-today-light.png"]}`),
    ],
    [
      "file-side-by-side",
      "admin",
      (page) => page.goto(`/files?sel=${ids["after-report-light.png"]}`),
    ],
    [
      "file-details",
      "admin",
      async (page) => {
        await page.goto(`/files?sel=${ids["coast-3.jpg"]}`);
        await button(page, "Details").click();
      },
    ],
    [
      "file-text",
      "admin",
      (page) => page.goto(`/files?sel=${ids["runbook.md"]}`),
    ],
    [
      "file-delete",
      "admin",
      async (page) => {
        await page.goto(`/files?sel=${ids["coast-3.jpg"]}`);
        await button(page, "More").click();
        await page.getByRole("menuitem", { name: "Delete" }).click();
        await page.getByLabel(/^Type .* to confirm$/u).waitFor();
      },
    ],
    [
      "upload",
      "admin",
      async (page) => {
        await page.goto("/files?tag=docs");
        await page.getByLabel("Choose files to upload").setInputFiles([
          { name: "one.txt", mimeType: "text/plain", buffer: Buffer.from("1") },
          { name: "two.txt", mimeType: "text/plain", buffer: Buffer.from("2") },
        ]);
        await dialog(page);
      },
    ],
    ["storage", "admin", (page) => page.goto("/system")],
    ["keys", "admin", (page) => page.goto("/keys")],
    [
      "key-created",
      "admin",
      async (page) => {
        await page.goto("/keys");
        await button(page, "New key").click();
        await page.getByLabel("Name", { exact: true }).fill("capture");
        await button(page, "Create key").click();
        await hideSecrets(page);
      },
    ],
    ["people", "admin", (page) => page.goto("/users")],
    [
      "person",
      "admin",
      async (page) => {
        await page.goto("/users");
        await button(page, "priya").click();
      },
    ],
    ["account", "admin", (page) => page.goto("/account")],
  ];
}

try {
  await waitFor("the server", async () => (await fetch(`${BASE}/healthz`)).ok);
  const cookie = await signIn(ADMIN);
  const ids = await seed(cookie);
  browser = await chromium.launch();
  const [name, value] = cookie.split("=");
  await Promise.all(
    [
      ["computer", { width: 1440, height: 900 }],
      ["phone", { width: 390, height: 844 }],
    ].flatMap(([device, viewport]) =>
      ["light", "dark"].map(async (colorScheme) => {
        const phone = device === "phone";
        for (const [screen, who, open] of screens(ids, phone)) {
          const context = await browser.newContext({
            baseURL: BASE,
            viewport,
            colorScheme,
            deviceScaleFactor: phone ? 3 : 2,
            hasTouch: phone,
            isMobile: phone,
          });
          if (who) await context.addCookies([{ name, value, url: BASE }]);
          const page = await context.newPage();
          await open(page);
          await page.waitForLoadState("networkidle");
          await page.screenshot({
            path: path.join(outDir, `${device}-${colorScheme}-${screen}.png`),
          });
          await context.close();
          console.log(`captured ${device} ${colorScheme} ${screen}`);
        }
      }),
    ),
  );
  console.log("done");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await stop();
}
