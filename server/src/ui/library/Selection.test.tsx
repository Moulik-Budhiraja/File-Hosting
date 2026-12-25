import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { FileMetadata } from "@/lib/types";
import {
  clickFile,
  fileLink,
  openConsole,
  pickedFiles,
  prepareBrowser,
  settle,
  settleTyping,
  shownFiles,
} from "@/testing/console";
import { ada, FakeServer, makeFile, problem, sam } from "@/testing/fake-server";

let copied: string[];
let downloads: Array<{ href: string; name: string }>;

beforeEach(() => {
  ({ copied, downloads } = prepareBrowser());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const letters = (extra: Partial<FileMetadata> = {}) =>
  ["a", "b", "c", "d", "e"].map((name) => makeFile(name, extra));

const bar = () => screen.queryByRole("toolbar", { name: "Selected files" });
const inBar = async (name: string) => {
  fireEvent.click(within(bar()!).getByRole("button", { name }));
  await settle();
};
const inMenu = async (name: string) => {
  fireEvent.click(within(screen.getByRole("menu")).getByText(name));
  await settle();
};
const tick = (name: string, init: MouseEventInit = {}) =>
  fireEvent.click(
    screen.getByRole("checkbox", { name: `Select ${name}` }),
    init,
  );
const key = (key: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
const rightClick = (name: string) =>
  fireEvent.contextMenu(fileLink(name), { clientX: 40, clientY: 50 });
const patches = (server: FakeServer) =>
  server.sent("PATCH").map(({ path, body }) => {
    const { tags, ...rest } = body as {
      tags?: { operation: string; values: string[] };
    };
    const id = path.split("/").at(-1);
    return tags ? [id, tags.operation, ...tags.values] : [id, rest];
  });

describe("choosing files", () => {
  test("a plain click opens a file, and chooses once something is chosen", async () => {
    await openConsole(new FakeServer(letters()));
    expect(bar()).toBeNull();
    clickFile("b", { metaKey: true });
    expect(pickedFiles()).toEqual(["b"]);
    clickFile("d");
    expect(pickedFiles()).toEqual(["b", "d"]);
    expect(within(bar()!).getByRole("status").textContent).toBe(
      "2 files selected",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    clickFile("b");
    clickFile("d");
    expect(bar()).toBeNull();
    clickFile("d");
    await settle();
    expect(screen.getByRole("dialog", { name: "d" })).toBeTruthy();
  });

  test("shift chooses everything between two files, in either direction", async () => {
    await openConsole(new FakeServer(letters()));
    tick("d");
    clickFile("b", { shiftKey: true });
    expect(pickedFiles()).toEqual(["b", "c", "d"]);
    // A range adds to what was chosen before.
    clickFile("b", { metaKey: true });
    clickFile("a", { metaKey: true });
    clickFile("a", { metaKey: true });
    clickFile("e", { metaKey: true });
    expect(pickedFiles()).toEqual(["c", "d", "e"]);
    tick("a");
    clickFile("b", { shiftKey: true });
    expect(pickedFiles()).toEqual(["a", "b", "c", "d", "e"]);
  });

  test("ctrl works like command, for keyboards without one", async () => {
    await openConsole(new FakeServer(letters()));
    clickFile("a", { ctrlKey: true });
    expect(pickedFiles()).toEqual(["a"]);
  });

  test("the keyboard moves between files, chooses and opens them", async () => {
    await openConsole(new FakeServer(letters()));
    key("ArrowRight");
    expect(document.activeElement).toBe(fileLink("a"));
    key("ArrowRight");
    key("x");
    expect(pickedFiles()).toEqual(["b"]);
    key("ArrowRight");
    key(" ", { shiftKey: true });
    expect(pickedFiles()).toEqual(["b", "c"]);
    key("ArrowLeft");
    expect(document.activeElement).toBe(fileLink("b"));
    key("Escape");
    expect(pickedFiles()).toEqual([]);
    key(" ");
    await settle();
    expect(screen.getByRole("dialog", { name: "b" })).toBeTruthy();
  });

  test("up and down go by where files are on screen", async () => {
    await openConsole(new FakeServer(letters()));
    // Two rows: a b c, then d e, with e under b.
    const places: Record<string, [number, number]> = {
      a: [0, 0],
      b: [100, 0],
      c: [200, 0],
      d: [0, 100],
      e: [100, 100],
    };
    for (const [name, [x, y]] of Object.entries(places))
      fileLink(name).closest("li")!.getBoundingClientRect = () =>
        new DOMRect(x, y, 90, 90);
    fileLink("b").focus();
    key("ArrowDown");
    expect(document.activeElement).toBe(fileLink("e"));
    key("ArrowUp");
    expect(document.activeElement).toBe(fileLink("b"));
    key("ArrowUp");
    expect(document.activeElement).toBe(fileLink("b"));
  });

  test("command A chooses every file shown, except while typing", async () => {
    await openConsole(new FakeServer(letters()));
    const field = screen.getByRole("searchbox");
    act(() => field.focus());
    key("a", { metaKey: true });
    expect(pickedFiles()).toEqual([]);
    act(() => field.blur());
    key("a", { metaKey: true });
    expect(pickedFiles()).toHaveLength(5);
  });

  test("a phone has a button to start and stop choosing", async () => {
    await openConsole(new FakeServer(letters()));
    fireEvent.click(screen.getByRole("button", { name: "View and filter" }));
    fireEvent.click(screen.getByRole("button", { name: "Select files" }));
    expect(within(bar()!).getByRole("status").textContent).toBe(
      "Choose files selected",
    );
    clickFile("a");
    expect(pickedFiles()).toEqual(["a"]);
    clickFile("a");
    // Nothing is chosen, but a tap still chooses.
    clickFile("c");
    expect(pickedFiles()).toEqual(["c"]);
    await inBar("Clear selection");
    expect(pickedFiles()).toEqual([]);
    expect(bar()).toBeNull();
  });

  test.each([
    ["Pictures", "?kind=image"],
    ["Only you", "?visibility=private"],
    ["Folders only", "?archive=tar.gz"],
  ])(
    "a change of filter to %s lets go of files no longer shown",
    async (name, search) => {
      await openConsole(new FakeServer(letters()));
      clickFile("a", { metaKey: true });
      fireEvent.click(screen.getByRole("button", { name: "View and filter" }));
      const panel = within(screen.getByRole("dialog"));
      fireEvent.click(
        panel.queryByRole("radio", { name }) ??
          panel.getByRole("checkbox", { name }),
      );
      await settle();
      expect(window.location.search).toBe(search);
      expect(bar()).toBeNull();
    },
  );

  test("a search keeps what was chosen, so files can be gathered", async () => {
    const server = new FakeServer(letters());
    await openConsole(server);
    clickFile("a", { metaKey: true });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "c" } });
    await settleTyping();
    clickFile("c");
    await inBar("Copy links");
    expect(copied[0]!.split("\n")).toEqual([
      server.files[0]!.preview_url,
      server.files[2]!.preview_url,
    ]);
  });

  test("a chosen file deleted somewhere else is no longer counted", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const server = new FakeServer(letters());
      await openConsole(server);
      clickFile("a", { metaKey: true });
      clickFile("b");
      server.files = server.files.slice(1);
      vi.advanceTimersByTime(6_000);
      fireEvent.focus(window);
      await settle();
      expect(within(bar()!).getByRole("status").textContent).toBe(
        "1 file selected",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the menu", () => {
  test("a right click acts on that file, or on all chosen when it is one of them", async () => {
    const server = new FakeServer(letters());
    await openConsole(server);
    clickFile("a", { metaKey: true });
    clickFile("b");
    rightClick("e");
    expect(screen.getByRole("menu", { name: "e" })).toBeTruthy();
    await inMenu("Copy direct link");
    expect(copied).toEqual([server.files[4]!.raw_url]);
    rightClick("b");
    expect(screen.getByRole("menu", { name: "2 files" })).toBeTruthy();
    await inMenu("Copy 2 links");
    expect(copied[1]).toBe(
      server.files
        .slice(0, 2)
        .map((file) => file.preview_url)
        .join("\n"),
    );
  });

  test("the menu key works too, and arrows, Escape and focus behave", async () => {
    await openConsole(new FakeServer(letters()));
    fileLink("a").focus();
    fireEvent.contextMenu(fileLink("a"), { clientX: 0, clientY: 0 });
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
    key("ArrowDown");
    expect(document.activeElement).toBe(items[0]);
    key("ArrowUp");
    expect(document.activeElement).toBe(items.at(-1));
    key("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(fileLink("a"));
  });

  test("M opens it for keyboards that have no menu key", async () => {
    await openConsole(new FakeServer(letters()));
    fileLink("b").focus();
    key("m");
    expect(screen.getByRole("menu", { name: "b" })).toBeTruthy();
  });

  test("a click anywhere else closes it", async () => {
    await openConsole(new FakeServer(letters()));
    rightClick("a");
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("download saves every chosen file under its own name", async () => {
    const server = new FakeServer(letters());
    await openConsole(server);
    clickFile("a", { metaKey: true });
    clickFile("b");
    rightClick("a");
    await inMenu("Download 2 files");
    expect(downloads).toEqual(
      server.files
        .slice(0, 2)
        .map((file) => ({ href: `/raw/${file.id}`, name: file.name })),
    );
  });
});

test("command C copies the links of the chosen files, not of selected text", async () => {
  const server = new FakeServer(letters());
  await openConsole(server);
  fileLink("c").focus();
  key("c", { metaKey: true });
  await settle();
  expect(copied).toEqual([server.files[2]!.preview_url]);
  vi.spyOn(window, "getSelection").mockReturnValue({
    toString: () => "some words",
  } as Selection);
  key("c", { metaKey: true });
  await settle();
  expect(copied).toHaveLength(1);
});

test("a file dragged out of the window carries its link and itself", async () => {
  const server = new FakeServer([
    makeFile("photo.png", { mime_type: "image/png" }),
  ]);
  await openConsole(server);
  const [file] = server.files;
  const data = new Map<string, string>();
  const drag = createEvent.dragStart(fileLink("photo.png"));
  Object.defineProperty(drag, "dataTransfer", {
    value: { setData: (type: string, value: string) => data.set(type, value) },
  });
  fireEvent(fileLink("photo.png"), drag);
  expect(Object.fromEntries(data)).toEqual({
    "text/uri-list": file!.preview_url,
    "text/plain": file!.preview_url,
    DownloadURL: `image/png:photo.png:${file!.raw_url}`,
  });
});

describe("changing many files", () => {
  test("a tag goes on all of them, and what failed is said", async () => {
    const server = new FakeServer([
      makeFile("a", { tags: ["bcu"] }),
      makeFile("b"),
      makeFile("c"),
    ]);
    const [a, b, c] = server.files;
    server.answer("PATCH", `/api/files/${c!.id}`, () => problem(409, "Locked"));
    await openConsole(server);
    key("a", { metaKey: true });
    await inBar("Tags");
    const picker = screen.getByRole("dialog", { name: "3 files" });
    const choice = within(picker).getByRole("menuitemcheckbox", {
      name: "bcu",
    });
    // Only some have it, so the first click adds it to the rest.
    expect(choice.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(choice);
    await settle();
    expect(patches(server)).toEqual([
      [a!.id, "add", "bcu"],
      [b!.id, "add", "bcu"],
      [c!.id, "add", "bcu"],
    ]);
    expect(screen.getByText(/^1 of 3 files weren't changed/u)).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "Untagged, Today" }),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "bcu, Today" })).getAllByRole(
        "checkbox",
      ),
    ).toHaveLength(2);
  });

  test("access changes together and shows at once", async () => {
    const server = new FakeServer([
      makeFile("a"),
      makeFile("b", { visibility: "private" }),
    ]);
    await openConsole(server);
    key("a", { metaKey: true });
    await inBar("Access");
    const slow = server.hold("PATCH", () => true);
    await inMenu("Only you and admins");
    expect(fileLink("a").getAttribute("aria-label")).toContain(
      "Only you and admins",
    );
    slow.release();
    await settle();
    expect(patches(server)).toEqual(
      server.files.map(({ id }) => [id, { visibility: "private" }]),
    );
  });

  test("deleting needs the number typed, and a second try finishes the rest", async () => {
    const server = new FakeServer(letters());
    const [, b] = server.files;
    server.answer("DELETE", `/api/files/${b!.id}`, () => problem(500), 1);
    await openConsole(server);
    for (const name of ["a", "b", "c"]) clickFile(name, { metaKey: true });
    await inBar("Delete");
    const dialog = screen.getByRole("dialog", { name: "Delete 3 files?" });
    const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "Delete files",
    });
    const field = within(dialog).getByLabelText("Type 3 to confirm");
    expect(confirm.disabled).toBe(true);
    fireEvent.change(field, { target: { value: "2" } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(field, { target: { value: "3" } });
    fireEvent.click(confirm);
    await settle();
    expect(within(dialog).getByRole("alert").textContent).toMatch(
      /^1 of 3 files weren't deleted/u,
    );
    expect(shownFiles({ behind: true })).toEqual(["b", "d", "e"]);
    fireEvent.click(confirm);
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shownFiles()).toEqual(["d", "e"]);
    expect(bar()).toBeNull();
    clickFile("d");
    await settle();
    expect(screen.getByRole("dialog", { name: "d" })).toBeTruthy();
  });

  test("the delete key asks first, and focus goes on to the next file", async () => {
    const server = new FakeServer(letters());
    await openConsole(server);
    fileLink("b").focus();
    key("Backspace");
    expect(server.sent("DELETE")).toEqual([]);
    const dialog = screen.getByRole("dialog", { name: "Delete b?" });
    fireEvent.change(within(dialog).getByRole("textbox"), {
      target: { value: "b" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Delete file" }),
    );
    await settle();
    expect(shownFiles()).toEqual(["a", "c", "d", "e"]);
    await waitFor(() => expect(document.activeElement).toBe(fileLink("c")));
  });
});

describe("files that belong to someone else", () => {
  const mixed = () => [
    makeFile("mine", { owner_id: sam.id }),
    makeFile("theirs", { owner_id: ada.id }),
  ];

  test("a member can copy them but is offered no way to change them", async () => {
    const server = new FakeServer(mixed(), { viewer: sam });
    await openConsole(server, "/files?scope=all");
    clickFile("theirs", { metaKey: true });
    const names = () =>
      within(bar()!)
        .getAllByRole("button")
        .map((button) => button.textContent);
    expect(names()).toEqual(["Copy link", ""]);
    rightClick("theirs");
    const items = within(screen.getByRole("menu"))
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items.join()).not.toMatch(/Delete|Tags|Access|Owner/u);
    key("Escape");
    fileLink("theirs").focus();
    key("Delete");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("chosen together with their own, only their own are changed", async () => {
    const server = new FakeServer(mixed(), { viewer: sam });
    await openConsole(server, "/files?scope=all");
    key("a", { metaKey: true });
    await inBar("Access");
    await inMenu("Anyone signed in");
    expect(patches(server)).toEqual([
      [server.files[0]!.id, { visibility: "protected" }],
    ]);
    await inBar("Delete");
    expect(screen.getByRole("dialog", { name: "Delete mine?" })).toBeTruthy();
  });
});
