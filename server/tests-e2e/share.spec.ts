import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import sharp from "sharp";
import yazl from "yazl";

import {
  ensureUser,
  fileRecord,
  seedLibrary,
  signInContext,
  type SeededFile,
} from "./helpers";

// What someone sees who was sent a link. No account, no fonts or pictures from
// anywhere else, and no script but the one that moves a line between two.

async function zipOf(names: string[]): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  for (const name of names) zip.addBuffer(Buffer.from(name), name);
  zip.end();
  const parts: Buffer[] = [];
  for await (const part of zip.outputStream) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

let ids: Record<string, string>;
let bearer: string;
let owner: { username: string; password: string };

test.beforeAll(async ({ baseURL }) => {
  const picture = await sharp({
    create: { width: 1200, height: 800, channels: 3, background: "#2f8f6b" },
  })
    .png()
    .toBuffer();
  const wall = (background: string, width = 900, height = 600) =>
    sharp({ create: { width, height, channels: 3, background } })
      .png()
      .toBuffer();
  const files: SeededFile[] = [
    { name: "shared-photo.png", content: picture, type: "image/png" },
    {
      name: "shared-before-wall.png",
      content: await wall("#cc3333"),
      type: "image/png",
    },
    {
      name: "shared-after-wall.png",
      content: await wall("#3333cc"),
      type: "image/png",
    },
    {
      name: "shared-hidden-wall.png",
      content: await wall("#33cc33"),
      type: "image/png",
      visibility: "private",
    },
    {
      name: "shared-before-page.png",
      content: await wall("#cc3333", 400, 4000),
      type: "image/png",
    },
    {
      name: "shared-after-page.png",
      content: await wall("#3333cc", 400, 4000),
      type: "image/png",
    },
    {
      name: "shared-before-longer.png",
      content: await wall("#cc3333", 900, 1400),
      type: "image/png",
    },
    {
      name: "shared-after-longer.png",
      content: await wall("#3333cc", 900, 2000),
      type: "image/png",
    },
    { name: "shared-notes.txt", content: "Line one\n<b>not bold</b>" },
    {
      name: "shared-readme.md",
      type: "text/markdown",
      content:
        "# Shared heading\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>window.ran = true</script>\n\n![remote](https://example.com/x.png)\n\n[bad](javascript:alert(1))\n",
    },
    {
      name: "shared-bundle.zip",
      type: "application/zip",
      content: await zipOf(["docs/guide.txt", "readme.txt"]),
    },
    {
      name: "shared-members.txt",
      content: "For members",
      visibility: "protected",
    },
    { name: "shared-private.txt", content: "For me", visibility: "private" },
  ];
  const seeded = await seedLibrary(baseURL!, "share-owner", files);
  ids = seeded.ids;
  bearer = seeded.bearer;
  owner = seeded.user;
});

/** A link to compare two pictures of the same thing. */
function comparison(name: "wall" | "page" | "longer"): string {
  return `/${ids[`shared-after-${name}.png`]}?before=${ids[`shared-before-${name}.png`]}`;
}

async function openShared(page: Page, name: string): Promise<void> {
  const outside: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.hostname !== "127.0.0.1")
      outside.push(request.url());
  });
  await page.goto(`/${ids[name]}`);
  await page.waitForLoadState("networkidle");
  expect(outside).toEqual([]);
  await expect(page).toHaveTitle(name);
  await expect(page.locator("script")).toHaveCount(0);
}

test("a shared picture fills the page, with its name, facts and Download", async ({
  page,
  baseURL,
}) => {
  await openShared(page, "shared-photo.png");
  const image = page.getByRole("img", { name: "shared-photo.png" });
  await expect(image).toBeVisible();
  const { ratio, natural } = await image.evaluate(
    async (element: HTMLImageElement) => {
      await element.decode();
      const box = element.getBoundingClientRect();
      return { ratio: box.width / box.height, natural: element.naturalWidth };
    },
  );
  expect(natural).toBeGreaterThan(0);
  expect(ratio).toBeCloseTo(1.5, 1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveAttribute(
    "title",
    "shared-photo.png",
  );
  await expect(page.getByRole("link", { name: "Download" })).toHaveAttribute(
    "href",
    `/raw/${ids["shared-photo.png"]}`,
  );

  // Details open without a script.
  const record = await fileRecord(baseURL!, ids["shared-photo.png"]!);
  await expect(page.getByText(record!.sha256)).toBeHidden();
  await page.getByText("Details", { exact: true }).click();
  await expect(page.getByText(record!.sha256)).toBeVisible();
  await expect(page.getByText("1200 × 800")).toBeVisible();
});

test("shared text and documents are shown, never run", async ({ page }) => {
  await openShared(page, "shared-notes.txt");
  await expect(page.getByText("<b>not bold</b>")).toBeVisible();

  await openShared(page, "shared-readme.md");
  await expect(
    page.getByRole("heading", { name: "Shared heading" }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "2" })).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { ran?: boolean }).ran),
  ).toBeUndefined();
  await expect(page.locator('a[href^="javascript"]')).toHaveCount(0);
  await expect(page.getByText("Image omitted: remote")).toBeVisible();
});

test("a shared archive says what it is and what is inside", async ({
  page,
}) => {
  await openShared(page, "shared-bundle.zip");
  await expect(
    page.getByRole("heading", { name: "shared-bundle.zip" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Download" })).toBeVisible();
  // The list is made in the background after the upload.
  await expect(async () => {
    await page.reload();
    await expect(page.getByText("guide.txt", { exact: true })).toBeVisible({
      timeout: 500,
    });
  }).toPass({ timeout: 25_000 });
  await expect(page.getByText("readme.txt", { exact: true })).toBeVisible();
});

test("files for members and private files open only for those they are for", async ({
  browser,
  page,
  baseURL,
}) => {
  const missing = "This link doesn't exist or you don't have access.";
  for (const name of ["shared-members.txt", "shared-private.txt"]) {
    await page.goto(`/${ids[name]}`);
    await expect(page.getByRole("heading", { name: missing })).toBeVisible();
    await expect(page.getByText(name)).toHaveCount(0);
  }

  const other = await ensureUser(baseURL!, "share-other", "member");
  const context = await browser.newContext({ baseURL });
  await signInContext(context, baseURL!, other.username, other.password);
  const theirs = await context.newPage();
  await theirs.goto(`/${ids["shared-members.txt"]}`);
  await expect(theirs.getByText("For members")).toBeVisible();
  await theirs.goto(`/${ids["shared-private.txt"]}`);
  await expect(theirs.getByRole("heading", { name: missing })).toBeVisible();
  await context.close();

  const mine = await browser.newContext({
    baseURL,
    extraHTTPHeaders: { authorization: `Bearer ${bearer}` },
  });
  const own = await mine.newPage();
  await own.goto(`/${ids["shared-private.txt"]}`);
  await expect(own.getByText("For me")).toBeVisible();
  await mine.close();
});

test("a missing link looks the same as a refused one and takes as long", async ({
  request,
}) => {
  const time = async (path: string) => {
    const runs: number[] = [];
    let body = "";
    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      const response = await request.get(path);
      body = await response.text();
      runs.push(performance.now() - started);
    }
    return { body, middle: runs.sort((a, b) => a - b)[2]! };
  };
  const refused = await time(`/${ids["shared-private.txt"]}`);
  const missing = await time("/zzzzzz8");
  expect(missing.body).toBe(refused.body);
  expect(Math.abs(missing.middle - refused.middle)).toBeLessThan(75);
});

test("a comparison link moves a line between two pictures", async ({
  page,
}) => {
  await page.goto(comparison("wall"));
  await expect(page).toHaveTitle("shared-after-wall.png");
  const newer = page.getByRole("img", { name: "shared-after-wall.png" });
  const older = page.getByRole("img", { name: "Before", exact: true });
  const line = page.getByRole("slider");
  const side = (name: string) =>
    page.getByRole("button", { name, exact: true });
  for (const image of [newer, older])
    await expect
      .poll(() =>
        image.evaluate((element: HTMLImageElement) => element.naturalWidth),
      )
      .toBeGreaterThan(0);
  expect(await newer.boundingBox()).toEqual(await older.boundingBox());
  await expect(side("Compare")).toHaveAttribute("aria-pressed", "true");
  await expect(line).toHaveAttribute("aria-valuenow", "50");

  // What is on the screen, left and right of the line.
  const box = (await newer.boundingBox())!;
  const colorAt = async (share: number) => {
    const { data } = await sharp(
      await page.screenshot({
        clip: {
          x: box.x + box.width * share,
          y: box.y + box.height - 40,
          width: 1,
          height: 1,
        },
      }),
    )
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return data[0]! > data[2]! ? "before" : "after";
  };
  expect(await colorAt(0.4)).toBe("before");
  expect(await colorAt(0.6)).toBe("after");

  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, y, { steps: 5 });
  await page.mouse.up();
  await expect(line).toHaveAttribute("aria-valuenow", "80");
  await expect.poll(() => colorAt(0.6)).toBe("before");
  await page.mouse.click(box.x + box.width * 0.2, y);
  await expect(line).toHaveAttribute("aria-valuenow", "20");
  await expect.poll(() => colorAt(0.4)).toBe("after");

  await line.focus();
  await page.keyboard.press("ArrowRight");
  await expect(line).toHaveAttribute("aria-valuenow", "24");
  await page.keyboard.press("End");
  await expect(line).toHaveAttribute("aria-valuenow", "100");

  await side("After").click();
  await expect(line).toBeHidden();
  await expect.poll(() => colorAt(0.1)).toBe("after");
  await side("Before").click();
  await expect.poll(() => colorAt(0.9)).toBe("before");
  await side("Compare").click();
  await expect(line).toBeVisible();
});

test("a comparison link works without a script, and hides what it may not show", async ({
  browser,
  page,
}) => {
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const unscripted = await plain.newPage();
  await unscripted.goto(comparison("wall"));
  await expect(
    unscripted.getByRole("img", { name: "shared-after-wall.png" }),
  ).toBeVisible();
  await expect(unscripted.getByRole("slider")).toHaveCount(0);
  await expect(unscripted.getByText("Compare")).toBeHidden();
  await plain.close();

  await page.goto(
    `/${ids["shared-after-wall.png"]}?before=${ids["shared-hidden-wall.png"]}`,
  );
  await expect(
    page.getByRole("img", { name: "shared-after-wall.png" }),
  ).toBeVisible();
  await expect(page.locator("script, [role=slider]")).toHaveCount(0);
  expect(await page.content()).not.toContain(ids["shared-hidden-wall.png"]!);
});

test("two pages of different lengths are next to each other, whole, with their tops level", async ({
  browser,
}) => {
  for (const [width, height, scripted] of [
    [1440, 900, true],
    [1440, 900, false],
    [390, 844, true],
  ] as const) {
    const context = await browser.newContext({
      viewport: { width, height },
      javaScriptEnabled: scripted,
    });
    const page = await context.newPage();
    await page.goto(comparison("longer"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveAttribute(
      "title",
      "shared-longer",
    );
    const box = async (name: string) =>
      (await page.getByRole("img", { name, exact: true }).boundingBox())!;
    const [older, newer] = [
      await box("Before"),
      await box("shared-after-longer.png"),
    ];
    expect(newer.y).toBeCloseTo(older.y, 0);
    expect(newer.width).toBeCloseTo(older.width, 0);
    expect(newer.x).toBeGreaterThan(older.x + older.width);
    expect(newer.x + newer.width).toBeLessThanOrEqual(width);
    expect(newer.y + newer.height).toBeLessThanOrEqual(height);
    expect(newer.height / newer.width).toBeCloseTo(2000 / 900, 1);
    for (const said of ["Before", "After"])
      await expect(page.getByText(said, { exact: true })).toBeVisible();
    await expect(page.getByRole("slider")).toHaveCount(0);
    await context.close();
  }
});

test("in the library the two zoom as one, to what was clicked", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL });
  await signInContext(context, baseURL!, owner.username, owner.password);
  const page = await context.newPage();
  const thrown: string[] = [];
  page.on("pageerror", (error) => thrown.push(String(error)));
  await page.goto(`/files?sel=${ids["shared-after-longer.png"]}`);
  const newer = page.locator(".stage-frame").nth(1);
  const stage = (await page.locator(".stage").boundingBox())!;
  const before = (await newer.boundingBox())!;
  await page.mouse.click(
    before.x + before.width * 0.25,
    before.y + before.height * 0.6,
  );
  await expect(page.getByRole("button", { name: "Zoom out" })).toHaveCount(2);
  await expect
    .poll(async () => (await newer.boundingBox())!.width)
    .toBeGreaterThan(before.width * 1.5);
  const box = (await newer.boundingBox())!;
  expect(box.x + box.width * 0.25).toBeGreaterThan(stage.x);
  expect(box.x + box.width * 0.25).toBeLessThan(stage.x + stage.width);
  expect(box.y + box.height * 0.6).toBeCloseTo(stage.y + stage.height / 2, -1);
  await page.keyboard.press("Escape");
  expect(thrown).toEqual([]);
  await context.close();
});

test("the line stays where it is held", async ({ page }) => {
  await page.goto(comparison("wall"));
  const line = page.getByRole("slider");
  const frame = (await page.locator(".pair").boundingBox())!;
  const press = async (offset: number, sideways = 0) => {
    const box = (await line.boundingBox())!;
    const x = box.x + box.width / 2 + offset;
    await page.mouse.move(x, box.y + 22);
    await page.mouse.down();
    if (sideways) await page.mouse.move(x + sideways, box.y + 22, { steps: 4 });
    await page.mouse.up();
  };
  for (const offset of [-20, 20]) {
    await press(offset);
    await expect(line).toHaveAttribute("aria-valuenow", "50");
  }
  await press(20, frame.width / 4);
  await expect(line).toHaveAttribute("aria-valuenow", "75");
  // The arrow keys go on from here, without a ring around the handle.
  await expect(line).toBeFocused();
  expect(await line.evaluate((e) => e.matches(":focus-visible"))).toBe(false);
  await page.keyboard.press("ArrowLeft");
  await expect(line).toHaveAttribute("aria-valuenow", "71");
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("nothing covers the details of a comparison", async ({ page }) => {
    await page.goto(comparison("wall"));
    await page.locator("summary").tap();
    const last = page.locator(".facts dd").last();
    await expect(last).toBeVisible();
    // The sheet arrives with a short movement.
    await expect
      .poll(() =>
        last.evaluate((element) => {
          const { left, right, top, bottom } = element.getBoundingClientRect();
          return [top + 2, bottom - 2].every((y) =>
            element.contains(document.elementFromPoint((left + right) / 2, y)),
          );
        }),
      )
      .toBe(true);
    const after = page.getByRole("button", { name: "After", exact: true });
    const box = (await after.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(after).toHaveAttribute("aria-pressed", "false");
    await page.touchscreen.tap(195, 100);
    await expect(last).toBeHidden();
    await after.tap();
    await expect(after).toHaveAttribute("aria-pressed", "true");
  });

  test("the handle is in the middle of the picture", async ({ page }) => {
    await page.goto(comparison("wall"));
    const middle = async (selector: string) => {
      const box = (await page.locator(selector).boundingBox())!;
      return box.y + box.height / 2;
    };
    const difference = (await middle(".handle")) - (await middle(".pair"));
    expect(Math.abs(difference)).toBeLessThan(1);
  });

  test("a finger that scrolls leaves the line alone", async ({ page }) => {
    await page.goto(comparison("page"));
    const line = page.getByRole("slider");
    await expect(line).toBeVisible();
    const session = await page.context().newCDPSession(page);
    const touch = (type: string, points: Array<{ x: number; y: number }>) =>
      session.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints: points.map((point, id) => ({ ...point, id })),
      });
    const swipe = async (across: number, up: number) => {
      await touch("touchStart", [{ x: 60, y: 600 }]);
      for (let step = 1; step <= 40; step += 1)
        await touch("touchMove", [
          { x: 60 + (across * step) / 40, y: 600 - (up * step) / 40 },
        ]);
      await touch("touchEnd", []);
    };
    // The page glides on for a moment once the finger has left.
    const scrolled = async () => {
      let last = -1;
      let now = await page.evaluate(() => window.scrollY);
      while (now !== last) {
        await page.waitForTimeout(100);
        [last, now] = [now, await page.evaluate(() => window.scrollY)];
      }
      return now;
    };

    // Straight up, then with more and more of a slant.
    for (const slant of [0, 0.3, 0.8]) {
      const from = await scrolled();
      await swipe(200 * slant, 200);
      expect(await scrolled()).toBeGreaterThan(from + 100);
      await expect(line).toHaveAttribute("aria-valuenow", "50");
    }
    const rest = await scrolled();
    await swipe(240, 20);
    await expect(line).toHaveAttribute("aria-valuenow", "77");
    expect(await scrolled()).toBe(rest);

    // A second finger is there to zoom, not to pull the line to itself.
    const { x, y } = (await line.boundingBox())!;
    await touch("touchStart", [{ x: x + 22, y: y + 22 }]);
    await touch("touchMove", [{ x: x + 2, y: y + 22 }]);
    await expect(line).toHaveAttribute("aria-valuenow", "72");
    await touch("touchStart", [
      { x: x + 2, y: y + 22 },
      { x: 40, y: 300 },
    ]);
    await touch("touchMove", [
      { x: x + 2, y: y + 22 },
      { x: 80, y: 300 },
    ]);
    await touch("touchEnd", []);
    await expect(line).toHaveAttribute("aria-valuenow", "72");
  });

  test("a tap moves the line and marks nothing", async ({ page }) => {
    await page.goto(comparison("wall"));
    const line = page.getByRole("slider");
    const { y } = (await page.locator(".pair").boundingBox())!;
    await page.touchscreen.tap(312, y + 30);
    await expect(line).toHaveAttribute("aria-valuenow", "80");
    await expect(line).not.toBeFocused();
  });
});

/** Opens a link that is on another site, so the browser sends no cookie. */
async function arrive(context: BrowserContext, link: string): Promise<Page> {
  await context.route("http://elsewhere.example/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<a href="${link}">A picture</a>`,
    }),
  );
  const page = await context.newPage();
  await page.goto("http://elsewhere.example/");
  await page.getByRole("link", { name: "A picture" }).click();
  return page;
}

test("only someone signed in gets to the library from a link on another site", async ({
  browser,
  baseURL,
}) => {
  const id = ids["shared-photo.png"]!;
  for (const signedIn of [true, false]) {
    const context = await browser.newContext({ baseURL });
    if (signedIn)
      await signInContext(context, baseURL!, owner.username, owner.password);
    const asked = context.waitForEvent("response", {
      predicate: (response) =>
        response.url().endsWith(`/${id}`) &&
        response.request().resourceType() === "fetch",
    });
    const page = await arrive(context, `${baseURL}/${id}`);
    await (await asked).finished();
    const link = page.getByRole("link", { name: "Open in library" });
    if (signedIn) {
      await link.click();
      await expect(page).toHaveURL(new RegExp(`/files\\?sel=${id}$`, "u"));
    } else {
      await page.waitForTimeout(200);
      await expect(link).toHaveCount(0);
    }
    await context.close();
  }
});

test("a link on another site compares with a private picture only for its owner", async ({
  browser,
  baseURL,
}) => {
  const hidden = ids["shared-hidden-wall.png"]!;
  const link = `${baseURL}/${ids["shared-after-wall.png"]}?before=${hidden}`;
  for (const signedIn of [true, false]) {
    const context = await browser.newContext({ baseURL });
    if (signedIn)
      await signInContext(context, baseURL!, owner.username, owner.password);
    const page = await arrive(context, link);
    const newer = page.getByRole("img", { name: "shared-after-wall.png" });
    const line = page.getByRole("slider");
    // The browser leaves the cookie out of a reload as well.
    for (const visit of ["arriving", "reloading"]) {
      if (visit === "reloading") await page.reload();
      await expect(newer).toBeVisible();
      if (signedIn) {
        await expect(line, visit).toBeVisible();
        await line.press("ArrowRight");
        await expect(line).toHaveAttribute("aria-valuenow", "54");
        await expect(newer).toHaveCount(1);
        await expect(
          page.getByRole("link", { name: "Open in library" }),
        ).toHaveCount(1);
      } else {
        await page.waitForLoadState("networkidle");
        await expect(page.locator(".pair")).toHaveCount(0);
        expect(await page.content(), visit).not.toContain(hidden);
      }
    }
    await context.close();
  }
});

test("a private link on another site opens for its owner, and for nobody else", async ({
  browser,
  baseURL,
}) => {
  const link = `${baseURL}/${ids["shared-hidden-wall.png"]}`;
  for (const signedIn of [true, false]) {
    const context = await browser.newContext({ baseURL });
    if (signedIn)
      await signInContext(context, baseURL!, owner.username, owner.password);
    let asked = 0;
    context.on("request", (request) => {
      if (request.url() === link) asked += 1;
    });
    const page = await arrive(context, link);
    if (signedIn) {
      await expect(
        page.getByRole("img", { name: "shared-hidden-wall.png" }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Open in library" }),
      ).toBeVisible();
    } else {
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
      await page.waitForTimeout(400);
    }
    expect(asked).toBe(2);
    // Back goes to where the link was, not to the page that asked again.
    await page.goBack();
    await expect(page).toHaveURL("http://elsewhere.example/");
    await context.close();
  }
});
