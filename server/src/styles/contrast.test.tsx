import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

type Tokens = Record<string, string>;

function channels(color: string): number[] {
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/iu.exec(color);
  if (!hex) throw new Error(`not a solid color: ${color}`);
  return hex.slice(1).map((pair) => {
    const value = Number.parseInt(pair, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
}

function luminance(color: string): number {
  const [red, green, blue] = channels(color);
  return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
}

function contrast(foreground: string, background: string): number {
  const [darker, lighter] = [luminance(foreground), luminance(background)].sort(
    (a, b) => a - b,
  );
  return (lighter! + 0.05) / (darker! + 0.05);
}

/** The first :root block is light. The one in the dark media query overrides it. */
function themes(source: string): { light: Tokens; dark: Tokens } {
  const [light, dark] = [...source.matchAll(/:root\s*\{([^}]*)\}/gu)].map(
    ([, block]) =>
      Object.fromEntries(
        [...block!.matchAll(/(--[\w-]+):\s*([^;}]+)/gu)].map(
          ([, name, value]) => [name!, value!.replace(/\s+/gu, " ").trim()],
        ),
      ),
  );
  if (!light || !dark) throw new Error("expected a light and a dark theme");
  return { light, dark: { ...light, ...dark } };
}

/** Follows var() and color-mix() down to one solid color. */
function solid(value: string, colors: Tokens): string {
  const token = /^var\((--[\w-]+)\)$/u.exec(value);
  if (token) return solid(colors[token[1]!]!, colors);
  const mix = /^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/u.exec(value);
  if (!mix) return value;
  const share = Number(mix[2]) / 100;
  const [first, second] = [mix[1]!, mix[3]!].map((part) =>
    solid(part, colors)
      .slice(1)
      .match(/../gu)!
      .map((pair) => Number.parseInt(pair, 16)),
  );
  return `#${first!
    .map((channel, index) =>
      Math.round(channel * share + second![index]! * (1 - share))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

const globals = readFileSync("src/styles/globals.css", "utf8");
const library = readFileSync("src/styles/library.css", "utf8");

/** The text color a rule sets. */
function textColor(css: string, selector: string, colors: Tokens): string {
  const at = css.indexOf(`${selector} {`);
  const rule = at === -1 ? "" : css.slice(at, css.indexOf("}", at));
  const color = /[\s;{]color: ([^;]+);/u.exec(rule)?.[1];
  if (!color) throw new Error(`${selector} sets no color`);
  return solid(color, colors);
}

const app = themes(globals);
const share = themes(readFileSync("src/server/files/preview.ts", "utf8"));
const missing = themes(readFileSync("src/server/files/unavailable.ts", "utf8"));

describe.each(["light", "dark"] as const)("%s theme contrast", (theme) => {
  const colors = app[theme];

  test.each([
    [
      "--ink",
      ["--ground", "--side", "--fill", "--selected", "--raised", "--picked"],
    ],
    ["--ink-2", ["--ground", "--side", "--fill", "--raised", "--raised-fill"]],
    ["--link", ["--ground", "--side", "--raised"]],
    ["--warning-ink", ["--warning-ground"]],
    ["--bar-danger", ["--bar", "--bar-fill"]],
  ])("%s text is readable on every surface it sits on", (ink, grounds) => {
    for (const ground of grounds)
      expect(
        contrast(colors[ink]!, colors[ground]!),
        `${ink} on ${ground}`,
      ).toBeGreaterThanOrEqual(4.5);
  });

  // The hover of the blue button is the share page's too.
  test.each([
    "--accent",
    "--accent-hover",
    "--danger",
    "--danger-hover",
    "--bar",
    "--bar-fill",
  ])("white text is readable on %s", (fill) => {
    expect(contrast("#ffffff", colors[fill]!)).toBeGreaterThanOrEqual(4.5);
  });

  test("the grey text on a filled ground is still readable", () => {
    for (const [css, selector, ground] of [
      [globals, '.side-item[aria-current="page"] .side-count', "--selected"],
      [
        library,
        ".row[data-picked] :is(.row-tag, .row-size, .row-time)",
        "--picked",
      ],
    ] as const)
      expect(
        contrast(textColor(css, selector, colors), colors[ground]!),
        selector,
      ).toBeGreaterThanOrEqual(4.5);
  });

  test("red text is readable on every surface it sits on", () => {
    // Dark mode uses a lighter red for text than for buttons.
    const rules = [
      ...globals.matchAll(/\.field-error \{[^}]*color: ([^;]+);/gu),
    ];
    expect(rules).toHaveLength(2);
    const red = solid(rules[theme === "light" ? 0 : 1]![1]!, colors);
    for (const ground of ["--ground", "--side", "--raised", "--fill"])
      expect(contrast(red, colors[ground]!), ground).toBeGreaterThanOrEqual(
        4.5,
      );
  });

  test("control outlines stand out from what is around them", () => {
    for (const ground of ["--ground", "--side", "--raised"])
      expect(
        contrast(colors["--control-edge"]!, colors[ground]!),
        ground,
      ).toBeGreaterThanOrEqual(3);
  });

  test("the share page uses the app's own colors", () => {
    for (const [name, value] of Object.entries(share[theme]))
      expect(value, name).toBe(app[theme][name]);
  });

  test("the missing-link page uses the app's own colors and is readable", () => {
    const page = missing[theme];
    for (const name of ["--ground", "--ink", "--accent"])
      expect(page[name], name).toBe(colors[name]);
    expect(page["--button"]).toBe(colors["--selected"]);
    for (const ground of ["--ground", "--button", "--button-hover"])
      expect(contrast(page["--ink"]!, page[ground]!)).toBeGreaterThanOrEqual(
        4.5,
      );
  });
});
