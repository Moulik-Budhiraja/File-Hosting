import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { splitName } from "@/lib/names";

import { FileName, Highlight } from "./FileName";

afterEach(cleanup);

describe("the end of a long name stays in view", () => {
  test("a short name is left whole", () => {
    expect(splitName("notes.txt")).toEqual(["notes.txt", ""]);
  });

  test("a long name keeps its last letters apart, and loses none", () => {
    for (const name of [
      "Screenshot 2026-12-24 at 3.04.05 PM.png",
      "settings-command-palette-light.png",
      "a".repeat(200),
    ]) {
      const [start, end] = splitName(name);
      expect(start + end).toBe(name);
      expect(end.length).toBeGreaterThanOrEqual(6);
      expect(end.length).toBeLessThanOrEqual(13);
    }
  });

  // Each has one visible character made of several, right where the cut falls.
  test.each([
    ["a family", "👨‍👩‍👧‍👦"],
    ["a skin tone", "👍🏽"],
    ["a flag", "🇨🇦"],
    ["an accent typed as its own letter", "e\u0301"],
    ["a rainbow flag", "🏳️‍🌈"],
  ])("%s is never cut in half", (_, character) => {
    for (let before = 6; before < 14; before += 1) {
      const name = `${"n".repeat(20)}${character}${"x".repeat(before - 4)}.png`;
      const [start, end] = splitName(name);
      expect(start + end).toBe(name);
      expect(
        start.includes(character) || end.includes(character),
        `${start}|${end}`,
      ).toBe(true);
    }
  });
});

test("a search marks what it matched, capitals or not", () => {
  const marked = (text: string, needle: string) =>
    render(<Highlight text={text} needle={needle} />).container.innerHTML;
  expect(marked("Report-1.pdf", "port")).toBe("Re<b>port</b>-1.pdf");
  expect(marked("Report-1.pdf", "REPORT")).toBe("<b>Report</b>-1.pdf");
  expect(marked("Report-1.pdf", "zip")).toBe("Report-1.pdf");
  expect(marked("<b>x</b>", "x")).toBe("&lt;b&gt;<b>x</b>&lt;/b&gt;");
});

test("a searched name is shown whole, so the match can't be cut off", () => {
  const name = "a very long name with a match in the middle of it.png";
  const { container } = render(<FileName name={name} needle="match" />);
  expect(container.textContent).toBe(name);
  expect(container.querySelector("b")?.textContent).toBe("match");
});
