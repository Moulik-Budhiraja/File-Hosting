import { expect, test } from "@playwright/test";

import { ADMIN, fileItem, seedLibrary, signInContext } from "./helpers";

// P1-1 regression: the committed `npm run build && npm start` pair must
// serve a complete app — HTML, JS, CSS, and public assets — from the
// standalone output alone. /healthz passing is NOT sufficient.

test("login HTML references assets that all load with correct types", async ({
  request,
}) => {
  const page = await request.get("/login");
  expect(page.status()).toBe(200);
  const html = await page.text();

  const scriptSources = [...html.matchAll(/src="(\/_next\/[^"]+)"/gu)].map(
    (match) => match[1]!,
  );
  const styleSheets = [
    ...html.matchAll(/href="(\/_next\/[^"]+\.css[^"]*)"/gu),
  ].map((match) => match[1]!);
  expect(scriptSources.length).toBeGreaterThan(0);
  // Styles arrive with the page or in a file of their own, but they arrive.
  expect(styleSheets.length > 0 || /<style[^>]*>[^<]{500}/u.test(html)).toBe(
    true,
  );

  for (const source of scriptSources) {
    const asset = await request.get(source);
    expect(asset.status(), `${source} should be served`).toBe(200);
    expect(asset.headers()["content-type"] ?? "").toContain("javascript");
  }
  for (const sheet of styleSheets) {
    const asset = await request.get(sheet);
    expect(asset.status(), `${sheet} should be served`).toBe(200);
    expect(asset.headers()["content-type"] ?? "").toContain("css");
  }
});

test("public assets are served from the standalone output", async ({
  request,
}) => {
  const page = await (await request.get("/login")).text();
  const icons = [
    ...page.matchAll(/<link rel="(?:apple-touch-)?icon" href="([^"]+)"/gu),
  ].map(([, address]) => address!);
  expect(icons).toEqual(["/favicon.ico", "/icon.svg", "/apple-touch-icon.png"]);
  for (const address of icons) {
    const icon = await request.get(address);
    expect(icon.status(), address).toBe(200);
    expect(icon.headers()["content-type"], address).toContain("image/");
  }
});

test("the tab says which page it is", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await page.goto("/login");
  await expect(page).toHaveTitle("Sign in");
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  for (const [address, title] of [
    ["/files", "Files"],
    ["/tags", "Tags"],
    ["/account", "Account"],
    ["/keys", "API keys"],
    ["/users", "People"],
    ["/system", "Storage"],
  ] as const) {
    // As sent, and again once the page runs.
    const sent = await (await context.request.get(address)).text();
    expect(sent, address).toContain(`<title>${title}</title>`);
    await page.goto(address);
    await expect(page).toHaveTitle(title);
  }
  await context.close();
});

test("the login form is in the page itself and its script takes over", async ({
  browser,
  page,
}) => {
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const unscripted = await plain.newPage();
  await unscripted.goto("/login");
  await expect(unscripted.getByLabel("Username")).toBeVisible();
  await expect(
    unscripted.getByRole("button", { name: "Sign in" }),
  ).toBeVisible();
  await plain.close();

  // Only the script says what went wrong without leaving the page.
  await page.goto("/login");
  await page.getByLabel("Username").fill("nobody-here");
  await page.getByLabel("Password").fill("a wrong password 123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(
    page.getByText("Username or password is incorrect."),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/login$/u);
});

test("the files page is readable before any script has run", async ({
  browser,
  baseURL,
}) => {
  const { user } = await seedLibrary(baseURL!, "unscripted-owner", [
    { name: "first-paint.txt" },
  ]);
  const plain = await browser.newContext({ javaScriptEnabled: false });
  await signInContext(plain, baseURL!, user.username, user.password);
  const page = await plain.newPage();
  await page.goto("/files");
  await expect(fileItem(page, "first-paint.txt")).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("Untagged");
  await plain.close();
});
