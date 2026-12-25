import {
  expect,
  test,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";

import {
  ADMIN,
  ensureUser,
  expectNoSidewaysScroll,
  seedAggregateKeys,
  signInContext,
} from "./helpers";

const PHONE = { width: 390, height: 844 };
const SIZES = [
  ["laptop", { width: 1440, height: 900 }] as const,
  ["phone", PHONE] as const,
];

test.beforeEach(async ({ context, baseURL }) => {
  await seedAggregateKeys(baseURL!);
  await ensureUser(baseURL!, "layout-person", "member");
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
});

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });

/** Where each of these is on the screen, once nothing is animated any more. */
async function places(page: Page, ...items: Locator[]): Promise<string[]> {
  for (const item of items) await expect(item).toBeVisible();
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((each) => each.effect?.getTiming().iterations !== Infinity)
        .map((each) => each.finished),
    ),
  );
  return Promise.all(
    items.map(async (item) => {
      const { x, y } = (await item.boundingBox())!;
      return `${Math.round(x)}, ${Math.round(y)}`;
    }),
  );
}

const refuse = (status: number, code: string) => (route: Route) =>
  route.request().method() === "GET"
    ? route.continue()
    : route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify({ error: { code, message: "Refused" } }),
      });

test("everything fits on the narrowest phone, and the open page's name is in view", async ({
  page,
}) => {
  for (const width of [320, 344]) {
    await page.setViewportSize({ width, height: 640 });
    for (const path of ["account", "keys", "users", "system"]) {
      await page.goto(`/${path}`);
      const nav = page.getByRole("navigation", { name: "Settings" });
      const open = nav.locator("[aria-current=page]");
      await expect(open).toBeInViewport({ ratio: 1 });
      await expect(page.getByText("Loading…")).toHaveCount(0);
      await expectNoSidewaysScroll(page, `${path} at ${width}`);
    }
  }
});

for (const [name, size] of SIZES) {
  test(`password errors move nothing and keep to their own field (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto("/account");
    const again = page.getByLabel("New password again");
    const change = button(page, "Change password");
    const form = [page.getByLabel("New password", { exact: true }), again];
    const before = await places(page, ...form, change);
    await form[0]!.fill("short");
    await again.fill("different");
    await change.click();
    const error = page.getByText("Doesn't match.");
    await expect(error).toBeVisible();
    expect(await places(page, ...form, change)).toEqual(before);

    const [field, text, next] = await Promise.all(
      [again, error, change].map(async (each) => (await each.boundingBox())!),
    );
    const above = text!.y - (field!.y + field!.height);
    const below = next!.y - (text!.y + text!.height);
    expect(below).toBeGreaterThan(above * 2);
  });

  test(`a dialog stays where it is when something goes wrong (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto("/keys?scope=mine");
    const dialog = page.getByRole("dialog");
    const title = dialog.getByRole("heading");

    await button(page, "New key").click();
    const label = dialog.getByLabel("Name");
    const create = button(dialog, "Create key");
    let before = await places(page, title, label, create);
    await create.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    expect(await places(page, title, label, create)).toEqual(before);

    const keyName = `layout-${name}-key`;
    await label.fill(keyName);
    await create.click();
    const done = button(dialog, "Done");
    await expect(done).toBeVisible();
    before = await places(page, title, done);
    await page.route("**/api/api-keys/**", refuse(409, "api_key_limit"));
    await dialog.getByRole("checkbox").check();
    await expect(dialog.getByRole("alert")).toHaveText("Refused.");
    expect(await places(page, title, done)).toEqual(before);
    await page.unroute("**/api/api-keys/**");
    await page.route("**/api/api-keys/**", refuse(500, "internal_error"));
    const cancel = button(dialog, "Cancel key");
    await cancel.click();
    await expect(dialog.getByRole("alert")).toHaveText(
      /^Cancellation not confirmed/u,
    );
    expect(await places(page, title, done)).toEqual(before);
    await page.unroute("**/api/api-keys/**");
    await button(dialog, "Retry cancellation").click();
    await expect(dialog).toHaveCount(0);

    await page.goto("/users");
    await button(page, "Add person").click();
    const username = dialog.getByLabel("Username");
    const add = button(dialog, "Add person");
    const role = button(dialog, "Admin");
    before = await places(page, title, username, role, add);
    await username.fill(ADMIN.username);
    await add.click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    expect(await places(page, title, username, role, add)).toEqual(before);
    await button(dialog, "Cancel").click();

    await button(page, "layout-person").click();
    await button(page, "Reset password").click();
    // On a phone the person is in a dialog as well.
    const question = page.getByRole("dialog", { name: /^Reset password for/u });
    const reset = button(question, "Reset password");
    const asked = question.getByRole("heading");
    before = await places(page, asked, reset);
    await page.route("**/api/users/**", refuse(500, "internal_error"));
    await reset.click();
    await expect(question.getByRole("alert")).toBeVisible();
    expect(await places(page, asked, reset)).toEqual(before);
    await page.unroute("**/api/users/**");
  });

  test(`New key and Add person stay put while their lists arrive (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto("/account");
    // Slow enough to see the page before its list.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/\/api\/(?:api-keys|users)/u, async (route) => {
      await held;
      await route.continue();
    });
    const settings = page.getByRole("navigation", { name: "Settings" });
    const before: string[][] = [];
    const pages = [
      ["API keys", "New key"],
      ["People", "Add person"],
    ] as const;
    for (const [link, action] of pages) {
      await settings.getByRole("link", { name: link }).click();
      before.push(await places(page, button(page, action)));
    }
    release();
    for (const [index, [link, action]] of pages.entries()) {
      await settings.getByRole("link", { name: link }).click();
      await expect(page.getByRole("searchbox")).toBeVisible();
      expect(await places(page, button(page, action))).toEqual(before[index]);
    }
  });
}

test("on a phone a long list keeps its search and New key in reach", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto("/keys");
  const search = page.getByRole("searchbox");
  await expect(search).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 1_500));
  await expect(search).toBeInViewport({ ratio: 1 });
  await button(page, "New key").click();
  await expect(page.getByRole("dialog", { name: "New API key" })).toBeVisible();
});

test("on a tablet held sideways every settings page is a full tap target", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1180, height: 820 },
    hasTouch: true,
    isMobile: true,
    baseURL,
  });
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  const page = await context.newPage();
  await page.goto("/account");
  const links = page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link");
  await expect(links).toHaveCount(4);
  for (const link of await links.all())
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await context.close();
});

for (const colorScheme of ["light", "dark"] as const)
  test(`the actions for a person stay readable under the pointer (${colorScheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/users");
    await button(page, "layout-person").click();
    for (const name of ["Reset password", "Disable account"]) {
      await button(page, name).hover();
      const ratio = await button(page, name).evaluate((element) => {
        const canvas = document.createElement("canvas").getContext("2d")!;
        const light = (color: string) => {
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
          const [red, green, blue] = [
            ...canvas.getImageData(0, 0, 1, 1).data,
          ].map((channel) => {
            const value = channel / 255;
            return value <= 0.04045
              ? value / 12.92
              : ((value + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue! + 0.05;
        };
        const style = getComputedStyle(element);
        const [text, ground] = [
          light(style.color),
          light(style.backgroundColor),
        ];
        return Math.max(text, ground) / Math.min(text, ground);
      });
      expect(ratio, name).toBeGreaterThanOrEqual(4.5);
    }
  });
