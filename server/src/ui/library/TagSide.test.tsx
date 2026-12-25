import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { openConsole, prepareBrowser, settle } from "@/testing/console";
import { FakeServer, makeFile } from "@/testing/fake-server";

beforeEach(() => void prepareBrowser());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const many = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    makeFile(`${index}.zip`, {
      tags: [`tag-${String(index).padStart(2, "0")}`],
    }),
  );
const side = () => within(screen.getByRole("navigation", { name: "Files" }));
const tagNames = (from = side()) =>
  from
    .getAllByRole("link")
    .map((link) => link.getAttribute("data-tag"))
    .filter(Boolean);
const allTags = () => within(screen.getByRole("dialog", { name: "All tags" }));

test("recent tags are listed, the rest are one click away and searchable", async () => {
  await openConsole(new FakeServer(many(20)));
  expect(tagNames()).toEqual(
    Array.from(
      { length: 12 },
      (_, index) => `tag-${String(index).padStart(2, "0")}`,
    ),
  );
  fireEvent.click(side().getByRole("button", { name: /^All tags/u }));
  expect(tagNames(allTags())).toHaveLength(20);
  const field = allTags().getByLabelText("Find a tag");
  fireEvent.change(field, { target: { value: "19" } });
  expect(tagNames(allTags())).toEqual(["tag-19"]);
  fireEvent.change(field, { target: { value: "zzz" } });
  expect(allTags().getByText("No tags match")).toBeTruthy();
  fireEvent.change(field, { target: { value: "tag-1" } });
  // Not left to click whatever gets the focus next.
  expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(false);
  await settle();
  expect(window.location.search).toBe("?tag=tag-10");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the drawer has its own search over every tag", async () => {
  await openConsole(new FakeServer(many(20)));
  fireEvent.change(side().getByLabelText("Find a tag"), {
    target: { value: "tag-1" },
  });
  expect(tagNames()).toHaveLength(10);
  expect(
    fireEvent.keyDown(side().getByLabelText("Find a tag"), { key: "Enter" }),
  ).toBe(false);
  await settle();
  expect(window.location.search).toBe("?tag=tag-10");
  // The next time it opens with the usual list.
  expect(side().getByLabelText<HTMLInputElement>("Find a tag").value).toBe("");
  expect(tagNames()).toHaveLength(12);
});

test("the open tag stays listed and marked, even when it is an old one", async () => {
  await openConsole(new FakeServer(many(20)), "/files?tag=TAG-17");
  expect(tagNames()).toContain("tag-17");
  expect(
    side()
      .getAllByRole("link", { current: "page" })
      .map((link) => link.getAttribute("data-tag")),
  ).toEqual(["tag-17"]);
});

test("one tag too many is simply shown, not hidden behind a button", async () => {
  await openConsole(new FakeServer(many(13)));
  expect(tagNames()).toHaveLength(13);
  expect(side().queryByRole("button", { name: /^All tags/u })).toBeNull();
});

test("files without a tag have their own entry", async () => {
  const server = new FakeServer([...many(1), makeFile("loose.zip")]);
  await openConsole(server);
  fireEvent.click(side().getByRole("link", { name: /^Untagged/u }));
  await settle();
  expect(window.location.search).toBe("?untagged=1");
  expect(
    screen.getByRole("heading", { level: 1, name: "Untagged" }),
  ).toBeTruthy();
  expect(server.sent("GET", "/api/files")[0]!.params.get("untagged")).toBe(
    "true",
  );
  expect(screen.getAllByRole("checkbox")).toHaveLength(1);
});

test("pointing at a tag gets its files ready, once", async () => {
  const server = new FakeServer(many(3));
  await openConsole(server);
  const link = side().getByRole("link", { name: /^tag-01/u });
  fireEvent.pointerEnter(link);
  fireEvent.pointerEnter(link);
  await settle();
  fireEvent.click(link);
  await settle();
  expect(
    server.sent("GET", "/api/files").map((each) => each.params.get("tag")),
  ).toEqual(["tag-01"]);
});

test("a filter goes along to another tag, a search does not", async () => {
  await openConsole(new FakeServer(many(3)), "/files?q=0&kind=other");
  fireEvent.click(side().getByRole("link", { name: /^tag-02/u }));
  await settle();
  expect(window.location.search).toBe("?tag=tag-02&kind=other");
});

test("on a phone the menu opens the list, and closes by Escape, outside or choice", async () => {
  await openConsole(new FakeServer(many(2)));
  const drawer = screen.getByRole("navigation", { name: "Files" });
  const isOpen = () => drawer.getAttribute("data-open") === "true";
  const menu = screen.getByRole("button", { name: "Menu" });
  fireEvent.click(menu);
  expect(isOpen()).toBe(true);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(isOpen()).toBe(false);
  fireEvent.click(menu);
  fireEvent.click(side().getByRole("link", { name: /^tag-01/u }));
  await settle();
  expect(isOpen()).toBe(false);
});
