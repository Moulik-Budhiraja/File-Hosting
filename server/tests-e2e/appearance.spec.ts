import { expect, test, type Page } from "@playwright/test";

import { ADMIN, LEGACY_TOKEN, signInContext, uploadFile } from "./helpers";

// Every page follows the system, light or dark, and all of its text stays
// readable in both.

interface Look {
  ground: number;
  scheme: string;
  faint: string[];
}

function look(page: Page): Promise<Look> {
  return page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const pen = canvas.getContext("2d", { willReadFrequently: true })!;
    type Colour = [number, number, number, number];
    const parse = (value: string): Colour => {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = value;
      pen.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const over = (top: Colour, below: Colour): Colour => [
      top[0] * top[3] + below[0] * (1 - top[3]),
      top[1] * top[3] + below[1] * (1 - top[3]),
      top[2] * top[3] + below[2] * (1 - top[3]),
      1,
    ];
    const light = (colour: Colour): number => {
      const [r, g, b] = colour.slice(0, 3).map((channel) => {
        const part = channel / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const canvasColour: Colour = parse(
      matchMedia("(prefers-color-scheme: dark)").matches ? "#121212" : "#fff",
    );
    const behind = (element: Element | null): Colour => {
      if (element === null) return canvasColour;
      const own = parse(getComputedStyle(element).backgroundColor);
      return own[3] === 1 ? own : over(own, behind(element.parentElement));
    };
    const faint = new Set<string>();
    const texts = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    while (texts.nextNode()) {
      const text = texts.currentNode.textContent!.trim();
      const element = texts.currentNode.parentElement!;
      if (!text || element.closest("script, style, svg, :disabled")) continue;
      const box = element.getBoundingClientRect();
      if (
        box.width <= 1 ||
        !element.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      )
        continue;
      const style = getComputedStyle(element);
      const ground = behind(element);
      const ink = over(parse(style.color), ground);
      const [high, low] = [light(ink), light(ground)].sort((a, b) => b - a);
      const ratio = (high! + 0.05) / (low! + 0.05);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && +style.fontWeight >= 700);
      if (ratio < (large ? 3 : 4.5))
        faint.add(`"${text.slice(0, 40)}" ${ratio.toFixed(2)}`);
    }
    return {
      ground: light(behind(document.body)),
      scheme: getComputedStyle(document.documentElement).colorScheme,
      faint: [...faint],
    };
  });
}

test("every page is light or dark with the system, and readable either way", async ({
  browser,
  context,
  page,
  baseURL,
}) => {
  const text = await uploadFile(
    baseURL!,
    LEGACY_TOKEN,
    "appearance.md",
    "public",
    "# Heading\n\nText with `code`, a [link](https://example.com) and\n\n> a quote.\n",
    "text/markdown",
    ["Appearance"],
  );
  const archive = await uploadFile(
    baseURL!,
    LEGACY_TOKEN,
    "appearance.zip",
    "public",
    "not really a zip",
    "application/zip",
  );
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  const visitor = await (await browser.newContext({ baseURL })).newPage();
  const pages: Array<[Page, string]> = [
    [visitor, "/login?expired=1"],
    [visitor, `/${text.id}`],
    [visitor, `/${archive.id}`],
    [visitor, "/zzzzzz9"],
    [page, "/files"],
    [page, "/tags"],
    [page, `/files?sel=${text.id}`],
    [page, "/files?q=nothing-is-called-this"],
    [page, "/account"],
    [page, "/keys"],
    [page, "/users"],
    [page, "/system"],
  ];
  for (const [each, path] of pages) {
    await each.emulateMedia({ colorScheme: "light" });
    await each.goto(path);
    await expect(each.getByRole("heading").first()).toBeAttached();
    const day = await look(each);
    expect.soft(day.ground, `${path} is light`).toBeGreaterThan(0.8);
    expect.soft(day.faint, `${path} in light`).toEqual([]);

    // The system changes while the page is open.
    await each.emulateMedia({ colorScheme: "dark" });
    await each.waitForTimeout(250);
    const night = await look(each);
    expect.soft(night.ground, `${path} is dark`).toBeLessThan(0.05);
    expect.soft(night.faint, `${path} in dark`).toEqual([]);
    // Scroll bars and form fields only follow if the page says it can.
    expect.soft(night.scheme, path).toContain("dark");
  }
  await visitor.context().close();
});

test("someone who asked for less motion gets none", async ({
  context,
  page,
  baseURL,
}) => {
  await signInContext(context, baseURL!, ADMIN.username, ADMIN.password);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/files");
  await page.getByRole("button", { name: "View and filter" }).click();
  await expect(
    page.getByRole("dialog", { name: "View and filter" }),
  ).toBeInViewport();
  const longest = await page.evaluate(() =>
    Math.max(
      0,
      ...document
        .getAnimations()
        .map((animation) =>
          Number(animation.effect?.getComputedTiming().endTime ?? 0),
        ),
    ),
  );
  expect(longest).toBeLessThanOrEqual(1);
});
