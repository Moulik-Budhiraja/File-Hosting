import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { FileMetadata, TagSummary } from "@/lib/types";
import { makeFile } from "@/testing/fake-server";
import { findTags, TagPicker } from "./TagPicker";

afterEach(cleanup);

const tags: TagSummary[] = [
  "ping-mobile-replay",
  "ping-mobile",
  "Web",
  "old-ping",
].map((name) => ({ name, count: 1, bytes: 1, last_uploaded_at: "" }));

function open(files: FileMetadata[]) {
  const onChange = vi.fn();
  render(<TagPicker files={files} tags={tags} onChange={onChange} />);
  return onChange;
}

const type = (text: string) =>
  fireEvent.change(screen.getByLabelText("Find or add a tag"), {
    target: { value: text },
  });
const enter = () =>
  fireEvent.keyDown(screen.getByLabelText("Find or add a tag"), {
    key: "Enter",
  });
const choices = () =>
  screen.queryAllByRole("menuitemcheckbox").map((item) => item.textContent);

test("a tag typed in full wins over a longer one, then beginnings, then the rest", () => {
  expect(findTags(tags, "ping-mobile").map((tag) => tag.name)).toEqual([
    "ping-mobile",
    "ping-mobile-replay",
  ]);
  expect(findTags(tags, " PING ").map((tag) => tag.name)).toEqual([
    "ping-mobile-replay",
    "ping-mobile",
    "old-ping",
  ]);
  expect(findTags(tags, "  ")).toEqual(tags);
  expect(findTags(tags, "nothing")).toEqual([]);
});

describe("choosing", () => {
  test("Enter on an existing tag turns on that tag and no other", () => {
    const onChange = open([makeFile("a", { tags: ["ping-mobile-replay"] })]);
    type("ping-mobile");
    enter();
    expect(onChange.mock.calls).toEqual([["add", "ping-mobile"]]);
  });

  test("the file's own tags come first and are checked", () => {
    open([makeFile("a", { tags: ["web"] })]);
    expect(choices()[0]).toBe("Web");
    expect(
      screen.getByRole("menuitemcheckbox", { name: "Web", checked: true }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("menuitemcheckbox", { checked: false }),
    ).toHaveLength(3);
  });

  test("a tag all files have comes off, one only some have goes on", () => {
    const onChange = open([
      makeFile("a", { tags: ["Web", "old-ping"] }),
      makeFile("b", { tags: ["Web"] }),
    ]);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Web" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "old-ping" }));
    expect(onChange.mock.calls).toEqual([
      ["remove", "Web"],
      ["add", "old-ping"],
    ]);
  });

  test("a new name can be created, by click or Enter, with spaces trimmed", () => {
    const onChange = open([makeFile("a")]);
    type(" trip 2026 ");
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Create “trip 2026”" }),
    );
    type("ping-m");
    enter();
    expect(onChange.mock.calls).toEqual([
      ["add", "trip 2026"],
      ["add", "ping-m"],
    ]);
  });

  test("Enter with nothing typed does nothing", () => {
    const onChange = open([makeFile("a")]);
    type("   ");
    enter();
    expect(onChange).not.toHaveBeenCalled();
  });

  test.each([
    ["a,b", "Tags can't contain commas."],
    ["é".repeat(40), "That tag is too long."],
  ])("%s is refused before it is sent", (text, said) => {
    const onChange = open([makeFile("a")]);
    type(text);
    expect(screen.getByText(said)).toBeTruthy();
    enter();
    expect(onChange).not.toHaveBeenCalled();
  });
});
