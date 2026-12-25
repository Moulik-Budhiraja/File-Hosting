import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
  type BoundFunctions,
  type queries,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { FileMetadata } from "@/lib/types";
import {
  clickFile,
  endInView,
  fileLink,
  goBack,
  goForward,
  pass,
  openConsole,
  prepareBrowser,
  settle,
  settleTyping,
  shownFiles,
  toast,
} from "@/testing/console";
import { ada, FakeServer, makeFile, problem, sam } from "@/testing/fake-server";
import { FakeUpload } from "@/testing/fake-uploads";

let copied: string[];
let followed: string[];

beforeEach(() => {
  ({ copied, followed } = prepareBrowser());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const search = () => window.location.search;
const box = () =>
  screen.getByRole<HTMLInputElement>("searchbox", {
    name: "Search names and tags",
  });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
/** The title of the first group of files with this tag leads to all of them. */
const openTag = async (name: string) => {
  fireEvent.click(screen.getAllByRole("link", { name })[0]!);
  await settle();
};
const inPanel = async (
  act: (panel: BoundFunctions<typeof queries>) => void,
) => {
  fireEvent.click(screen.getByRole("button", { name: "View and filter" }));
  act(within(screen.getByRole("dialog", { name: "View and filter" })));
  await settle();
  if (screen.queryByRole("dialog", { name: "View and filter" }))
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  await settle();
};
const filter = (group: string, name: string) =>
  inPanel((panel) =>
    fireEvent.click(
      within(panel.getByRole("radiogroup", { name: group })).getByRole(
        "radio",
        { name },
      ),
    ),
  );
const lists = (server: FakeServer) => server.sent("GET", "/api/files");
const wholes = (server: FakeServer) => server.sent("GET", "/api/library");

function library() {
  return [
    makeFile("lock.png", { tags: ["bcu"], mime_type: "image/png" }),
    makeFile("lock.mp4", { tags: ["bcu"], mime_type: "video/mp4" }),
    makeFile("notes.txt", { mime_type: "text/plain", visibility: "private" }),
    makeFile("site", { archive: "tar.gz", tags: ["web"], owner_id: sam.id }),
  ];
}

describe("opening the library", () => {
  test("a page sent with its files shows them, then asks for the rest at once", async () => {
    const server = new FakeServer(library());
    const slow = server.hold("GET", "/api/library");
    await openConsole(server);
    expect(shownFiles()).toEqual(["lock.png", "lock.mp4", "notes.txt", "site"]);
    expect(
      screen.getByRole("heading", { level: 1, name: "Files" }),
    ).toBeTruthy();
    expect(document.title).toBe("Files");
    expect(server.requests.map(({ url }) => url)).toEqual(["/api/library"]);
    slow.release();
    await settle();
    expect(shownFiles()).toEqual(["lock.png", "lock.mp4", "notes.txt", "site"]);
  });

  test("once every file is here, nothing that is looked for asks the server", async () => {
    const server = new FakeServer(library());
    await openConsole(server);
    server.requests.length = 0;
    await openTag("bcu");
    expect(shownFiles()).toEqual(["lock.png", "lock.mp4"]);
    await filter("Kind", "Videos");
    expect(shownFiles()).toEqual(["lock.mp4"]);
    fireEvent.change(box(), { target: { value: "nothing" } });
    await settleTyping();
    expect(
      screen.getByRole("heading", { name: "No files match" }),
    ).toBeTruthy();
    expect(server.requests).toEqual([]);
  });

  test("without them, it asks and says it is loading", async () => {
    const server = new FakeServer(library());
    const slow = server.hold("GET", "/api/library");
    await openConsole(server, "/files", { responses: {} });
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    expect(screen.queryByText("No files")).toBeNull();
    slow.release();
    await settle();
    expect(shownFiles()).toHaveLength(4);
    expect(wholes(server)).toHaveLength(1);
    expect(lists(server)).toHaveLength(0);
  });

  test("a load that fails offers a retry and shows no internals", async () => {
    const server = new FakeServer(library());
    server.answer("GET", "/api/library", () => problem(500, "boom"), 1);
    server.answer("GET", "/api/files", () => problem(500, "boom"), 1);
    await openConsole(server, "/files", { responses: {} });
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("Couldn't load files")).toBeTruthy();
    expect(alert.textContent).not.toMatch(/api|500|boom/iu);
    await press("Retry");
    expect(shownFiles()).toHaveLength(4);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("files known from another list still show when a filter fails, with the retry", async () => {
    const server = new FakeServer(library());
    server.pageSize = 2;
    await openConsole(server);
    server.answer("GET", "/api/files", () => problem(503), 1);
    await filter("Who can open it", "Anyone");
    expect(shownFiles()).toEqual(["lock.png", "lock.mp4"]);
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't load files",
    );
    server.pageSize = 9;
    await press("Retry");
    expect(shownFiles()).toEqual(["lock.png", "lock.mp4", "site"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("an empty library offers an upload, an empty filter offers a way out", async () => {
    await openConsole(new FakeServer([]));
    expect(screen.getByRole("heading", { name: "No files" })).toBeTruthy();
    expect(screen.queryByText("Clear filters")).toBeNull();

    await filter("Who can open it", "Only you");
    expect(
      screen.getByRole("heading", { name: "No files match" }),
    ).toBeTruthy();
    expect(search()).toBe("?visibility=private");
    await press("Clear filters");
    expect(screen.getByRole("heading", { name: "No files" })).toBeTruthy();
    expect(search()).toBe("");
  });

  test("clearing the filters inside a tag stays in the tag", async () => {
    await openConsole(new FakeServer(library()), "/files?tag=bcu&kind=other");
    expect(
      screen.getByRole("heading", { name: "No files match" }),
    ).toBeTruthy();
    await press("Clear filters");
    expect(search()).toBe("?tag=bcu");
    expect(shownFiles()).toEqual(["lock.png", "lock.mp4"]);
  });
});

describe("the address bar", () => {
  test("says what is shown, so signing in again returns to the same place", async () => {
    await openConsole(
      new FakeServer(library()),
      "/files?q=lock&kind=image&visibility=public&scope=mine&tag=bcu",
    );
    expect(box().value).toBe("lock");
    expect(screen.getByRole("heading", { level: 1, name: "bcu" })).toBeTruthy();
    expect(
      screen
        .getAllByRole("button", { name: /^Remove filter / })
        .map((each) => each.textContent),
    ).toEqual(["Pictures", "Anyone", "Yours"]);
    expect(document.querySelector(".library-count")!.textContent).toBe(
      "1 file",
    );
    expect(document.title).toBe("bcu");
    expect(shownFiles()).toEqual(["lock.png"]);
  });

  test("another list starts at its top, and Back leaves the scroll alone", async () => {
    const scrolled = vi.spyOn(window, "scrollTo");
    await openConsole(
      new FakeServer([makeFile("a.zip", { tags: ["bcu"] }), makeFile("b.zip")]),
    );
    scrolled.mockClear();
    clickFile("a.zip");
    await settle();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await settle();
    expect(scrolled).not.toHaveBeenCalled();
    await openTag("bcu");
    expect(scrolled).toHaveBeenCalledExactlyOnceWith(0, 0);
    await goBack();
    expect(scrolled).toHaveBeenCalledOnce();
  });

  test("Back and Forward walk through tags, filters and opened files", async () => {
    const server = new FakeServer(library());
    await openConsole(server);
    await openTag("bcu");
    expect(search()).toBe("?tag=bcu");
    expect(shownFiles()).toEqual(["lock.png", "lock.mp4"]);
    await filter("Kind", "Videos");
    expect(search()).toBe("?tag=bcu&kind=video");
    clickFile("lock.mp4");
    await settle();
    expect(screen.getByRole("dialog", { name: "lock.mp4" })).toBeTruthy();

    await goBack();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(shownFiles()).toEqual(["lock.mp4"]);
    await goBack();
    expect(shownFiles()).toEqual(["lock.png", "lock.mp4"]);
    await goBack();
    expect(shownFiles()).toHaveLength(4);
    await goForward();
    expect(screen.getByRole("heading", { level: 1, name: "bcu" })).toBeTruthy();
    expect(shownFiles()).toEqual(["lock.png", "lock.mp4"]);
  });

  test("a word typed is one step, not one for every letter", async () => {
    await openConsole(new FakeServer(library()));
    await openTag("bcu");
    const steps = window.history.length;
    for (const text of ["m", "mp", "mp4"])
      fireEvent.change(box(), { target: { value: text } });
    expect(search()).toBe("?q=mp4&tag=bcu");
    expect(window.history.length).toBe(steps + 1);
    await settleTyping();
    // Back leads to what was there before it.
    await goBack();
    expect(box().value).toBe("");
    expect(search()).toBe("?tag=bcu");
    // So does emptying it, by which the search is gone from the history.
    fireEvent.change(box(), { target: { value: "png" } });
    await settleTyping();
    expect(shownFiles()).toEqual(["lock.png"]);
    fireEvent.keyDown(box(), { key: "Escape" });
    await waitFor(() => expect(search()).toBe("?tag=bcu"));
    expect(window.history.length).toBe(steps + 1);
    await goBack();
    expect(shownFiles()).toHaveLength(4);
  });

  test("every filter can be set from the panel and taken off again", async () => {
    // Too many files to send at once, so the server does the filtering.
    const server = new FakeServer(library(), { pageSize: 9 });
    await openConsole(server);
    await filter("Who can open it", "Only you");
    await filter("Uploaded by", "You");
    expect(search()).toBe("?visibility=private&scope=mine");
    expect(shownFiles()).toEqual(["notes.txt"]);
    expect(Object.fromEntries(lists(server).at(-1)!.params)).toMatchObject({
      visibility: "private",
      owner: "me",
    });
    await press("Remove filter Only you");
    expect(search()).toBe("?scope=mine");
    await press("Remove filter Yours");
    expect(search()).toBe("");
    await inPanel((panel) =>
      fireEvent.click(panel.getByRole("checkbox", { name: "Folders only" })),
    );
    expect(search()).toBe("?archive=tar.gz");
    expect(shownFiles()).toEqual(["site"]);
    await inPanel((panel) => fireEvent.click(panel.getByText("Clear filters")));
    expect(search()).toBe("");
    expect(shownFiles()).toHaveLength(4);
  });

  test("links to files and tags can be opened in a new tab", async () => {
    await openConsole(new FakeServer(library()), "/files?kind=image");
    const file = fileLink("lock.png");
    expect(file.getAttribute("href")).toMatch(
      /^\/files\?kind=image&sel=\w{7}$/u,
    );
    const [tag] = screen.getAllByRole("link", { name: /^bcu/u });
    expect(tag!.getAttribute("href")).toBe("/files?tag=bcu&kind=image");
    // The browser keeps clicks with a modifier for itself.
    fireEvent.click(tag!, { metaKey: true });
    expect(followed).toEqual(["/files?tag=bcu&kind=image"]);
    expect(search()).toBe("?kind=image");
  });
});

describe("whose files", () => {
  const files = () => [
    makeFile("mine.zip", { owner_id: sam.id, visibility: "private" }),
    makeFile("shared.zip", { owner_id: ada.id }),
    makeFile("secret.zip", { owner_id: ada.id, visibility: "private" }),
  ];

  test("a member starts with their own, filtered by the server", async () => {
    const server = new FakeServer(files(), { viewer: sam, pageSize: 9 });
    await openConsole(server, "/files", { responses: {} });
    expect(lists(server)[0]!.params.get("owner")).toBe("me");
    expect(shownFiles()).toEqual(["mine.zip"]);
    expect(search()).toBe("");
    expect(screen.queryByRole("button", { name: /Remove filter/u })).toBeNull();
    // Only an admin may ask who everyone is.
    expect(server.sent("GET", "/api/users")).toEqual([]);
  });

  test("a member without files of their own is shown the way to the others", async () => {
    await openConsole(new FakeServer(files().slice(1), { viewer: sam }));
    expect(screen.getByRole("heading", { name: "No files" })).toBeTruthy();
    await press("Show everyone's files");
    expect(search()).toBe("?scope=all");
    expect(shownFiles()).toEqual(["shared.zip"]);
  });

  test("a member's choice of everyone's files survives a reload", async () => {
    const server = new FakeServer(files(), { viewer: sam, pageSize: 9 });
    const first = await openConsole(server);
    await filter("Uploaded by", "Everyone");
    expect(search()).toBe("?scope=all");
    expect(lists(server).at(-1)!.params.has("owner")).toBe(false);
    expect(shownFiles()).toEqual(["mine.zip", "shared.zip"]);

    first.unmount();
    await openConsole(server, `/files${search()}`);
    expect(shownFiles()).toEqual(["mine.zip", "shared.zip"]);
    await press("Remove filter Everyone’s");
    expect(search()).toBe("");
    expect(shownFiles()).toEqual(["mine.zip"]);
  });
});

describe("searching", () => {
  test("files already here answer each letter, the server is asked once per pause", async () => {
    const server = new FakeServer([
      makeFile("report.pdf"),
      makeFile("photo.png"),
      makeFile("old report.pdf"),
    ]);
    server.pageSize = 2;
    await openConsole(server);
    expect(shownFiles()).toEqual(["report.pdf", "photo.png"]);
    for (const text of ["r", "re", "rep"])
      fireEvent.change(box(), { target: { value: text } });
    expect(shownFiles()).toEqual(["report.pdf"]);
    expect(lists(server)).toEqual([]);
    await settleTyping();
    expect(lists(server).map((each) => each.params.get("q"))).toEqual(["rep"]);
    expect(shownFiles()).toEqual(["report.pdf", "old report.pdf"]);
    // What matched is marked in the name.
    expect(fileLink("report.pdf").querySelector("b")?.textContent).toBe("rep");
  });

  test("a wildcard is matched against whole names", async () => {
    const server = new FakeServer(library(), { pageSize: 9 });
    await openConsole(server);
    fireEvent.change(box(), { target: { value: "*.mp4" } });
    await settleTyping();
    expect(lists(server)[0]!.params.get("name")).toBe("*.mp4");
    expect(shownFiles()).toEqual(["lock.mp4"]);
  });

  test("slash starts a search and Escape empties it", async () => {
    await openConsole(new FakeServer(library()));
    await userEvent.keyboard("/");
    expect(document.activeElement).toBe(box());
    await userEvent.keyboard("site");
    expect(shownFiles()).toEqual(["site"]);
    await userEvent.keyboard("{Escape}");
    expect(box().value).toBe("");
    expect(search()).toBe("");
    // Typed into a field, a slash is only a slash.
    await userEvent.type(box(), "a/b");
    expect(box().value).toBe("a/b");
  });

  test("a tag opened from a search result leaves the search behind", async () => {
    await openConsole(new FakeServer(library()), "/files?q=lock");
    const batch = screen.getByRole("region", { name: "bcu, Today" });
    fireEvent.click(within(batch).getByRole("link", { name: "bcu" }));
    await settle();
    expect(search()).toBe("?tag=bcu");
  });
});

describe("answers that arrive late", () => {
  test("a slow old answer never replaces the filter chosen after it", async () => {
    const server = new FakeServer(library(), { pageSize: 9 });
    const slow = server.hold(
      "GET",
      ({ path, params }) => path === "/api/files" && !params.has("visibility"),
    );
    await openConsole(server, "/files", { responses: {} });
    await filter("Who can open it", "Only you");
    expect(shownFiles()).toEqual(["notes.txt"]);
    slow.release();
    await settle();
    expect(shownFiles()).toEqual(["notes.txt"]);
    await press("Remove filter Only you");
    expect(shownFiles()).toHaveLength(4);
  });

  test("leaving the console stops what was still loading", async () => {
    const server = new FakeServer(library());
    server.hold("GET", "/api/library");
    const view = await openConsole(server, "/files", { responses: {} });
    const [request] = wholes(server);
    expect(request!.signal!.aborted).toBe(false);
    view.unmount();
    expect(request!.signal!.aborted).toBe(true);
  });
});

describe("long lists", () => {
  const many = (count: number, extra: Partial<FileMetadata> = {}) =>
    Array.from({ length: count }, (_, index) =>
      makeFile(`${index}.zip`, extra),
    );

  test("more files load as the end comes near", async () => {
    const server = new FakeServer(many(5));
    server.pageSize = 2;
    await openConsole(server);
    expect(shownFiles()).toHaveLength(2);
    await endInView(true);
    await waitFor(() => expect(shownFiles()).toHaveLength(5));
    expect(lists(server).map((each) => each.params.get("cursor"))).toEqual([
      "c2",
      "c4",
    ]);
  });

  test("a page that failed at the very end is asked for again by itself", async () => {
    vi.useFakeTimers();
    const server = new FakeServer(many(3));
    server.pageSize = 2;
    await openConsole(server);
    server.answer("GET", "/api/files", () => problem(502), 1);
    await endInView(true);
    expect(shownFiles()).toHaveLength(2);
    expect(lists(server)).toHaveLength(1);
    await pass(10_000);
    expect(shownFiles()).toHaveLength(3);
    // Nothing is left, so nothing more is asked for.
    const asked = lists(server).length;
    await pass(60_000);
    expect(lists(server)).toHaveLength(asked);
  });

  test("reaching the end while the list refreshes still loads the next page", async () => {
    vi.useFakeTimers();
    const server = new FakeServer(many(3));
    server.pageSize = 2;
    await openConsole(server);
    await pass(6_000);
    const refresh = server.hold("GET", "/api/files");
    fireEvent.focus(window);
    await endInView(true);
    refresh.release();
    await pass(10_000);
    expect(shownFiles()).toHaveLength(3);
  });

  test("a large batch is folded, and opens and closes", async () => {
    await openConsole(new FakeServer(many(30, { tags: ["scans"] })));
    const folded = shownFiles().length;
    expect(folded).toBeGreaterThan(5);
    expect(folded).toBeLessThan(20);
    fireEvent.click(
      screen.getByRole("link", { name: `Show ${30 - folded} more files` }),
    );
    await settle();
    // It opens in place, without a page of its own.
    expect(search()).toBe("");
    expect(shownFiles()).toHaveLength(30);
    await press("Show less");
    expect(shownFiles()).toHaveLength(folded);
  });

  test("inside a tag nothing is folded away", async () => {
    await openConsole(
      new FakeServer(many(30, { tags: ["scans"] })),
      "/files?tag=scans",
    );
    expect(shownFiles()).toHaveLength(30);
  });
});

test("files that share a name say when each was uploaded", async () => {
  const at = (time: string) => ({
    tags: ["bcu"],
    created_at: `2026-12-22T${time}:00.000Z`,
  });
  await openConsole(
    new FakeServer([
      makeFile("lock.zip", at("10:42")),
      makeFile("other.zip", at("10:00")),
      makeFile("lock.zip", at("09:16")),
    ]),
  );
  const facts = Array.from(
    document.querySelectorAll(".card-facts"),
    (each) => each.textContent,
  );
  // Written in the time zone of whoever runs this.
  expect(facts).toEqual([
    expect.stringMatching(/^1 KB, \d+:42 [AP]M$/u),
    "1 KB",
    expect.stringMatching(/^1 KB, \d+:16 [AP]M$/u),
  ]);
});

describe("as a list", () => {
  test("the list names a tag only where the title doesn't, and is read out whole", async () => {
    const long = "a-very-long-recording-of-the-whole-session-final.mp4";
    const server = new FakeServer([
      makeFile("a.zip", { tags: ["bcu"] }),
      makeFile(long, { tags: ["bcu"], visibility: "private" }),
      makeFile("c.zip", { tags: ["docs"] }),
    ]);
    await openConsole(server, "/files?tag=bcu");
    await filter("Layout", "List");
    const tags = () =>
      [...document.querySelectorAll(".row-tag")].map(
        (each) => each.textContent,
      );
    expect(tags()).toEqual(["", ""]);
    expect(
      screen.getByRole("link", { name: /^a-very/u }).getAttribute("aria-label"),
    ).toMatch(new RegExp(`^${long}, Only you and admins, 1 KB, `, "u"));

    fireEvent.click(screen.getByRole("link", { name: "All files" }));
    await settle();
    expect(tags()).toEqual(["bcu", "bcu", "docs"]);
  });

  test("rows show tag, size and time, and the choice is remembered", async () => {
    await openConsole(
      new FakeServer([
        makeFile("scan.pdf", {
          tags: ["tax", "2026"],
          size: 640 * 1024 * 1024,
        }),
      ]),
    );
    await filter("Layout", "List");
    const row = fileLink("scan.pdf");
    expect(within(row).getByText("640 MB")).toBeTruthy();
    expect(within(row).getByText("tax, 2026")).toBeTruthy();
    expect(within(row).getByText(/^Today, \d/u)).toBeTruthy();
    expect(document.cookie).toContain("fs_view=list");
    await filter("Layout", "Grid");
    expect(document.cookie).toContain("fs_view=grid");
  });

  test("who can open a file is said in words for those who can't see the icon", async () => {
    await openConsole(
      new FakeServer([
        makeFile("a.zip", { visibility: "private" }),
        makeFile("b.zip", { visibility: "protected" }),
        makeFile("c.zip"),
      ]),
      "/files",
      { layout: "list" },
    );
    const spoken = (name: string) => fileLink(name).getAttribute("aria-label");
    expect(spoken("a.zip")).toContain("Only you and admins");
    expect(spoken("b.zip")).toContain("Anyone signed in");
    expect(spoken("c.zip")).not.toContain("Anyone");
    await filter("Layout", "Grid");
    expect(spoken("a.zip")).toContain("Only you and admins");
    expect(spoken("c.zip")).not.toContain("Anyone");
  });
});

test.each([
  "<img src=x onerror=alert(1)>.html",
  "\u0635\u0648\u0631\u0629 \u0627\u0644\u0639\u0627\u0626\u0644\u0629 2026.png",
  "👨‍👩‍👧‍👦 family 🏳️‍🌈.jpg",
  "a&amp;b \"quoted\" 'name'.txt",
])("the name %s is shown exactly, as text", async (name) => {
  await openConsole(
    new FakeServer([makeFile(name, { tags: ["<b>tag</b>"] })]),
    "/files",
  );
  expect(shownFiles()).toEqual([name]);
  expect(document.querySelector("[onerror]")).toBeNull();
  expect(
    screen.getByRole("region", { name: "<b>tag</b>, Today" }),
  ).toBeTruthy();
  // Right-to-left names are laid out by their own direction.
  expect(fileLink(name).querySelector('[dir="auto"]')?.textContent).toBe(name);
});

describe("answers about the person", () => {
  test("an ended session goes to sign-in and comes back to this exact view", async () => {
    const server = new FakeServer(library(), { pageSize: 9 });
    const { leaveTo } = await openConsole(server);
    server.viewer = null;
    await filter("Kind", "Videos");
    expect(leaveTo).toHaveBeenCalledTimes(1);
    const [path, query] = (leaveTo.mock.calls[0]![0] as string).split("?");
    expect(path).toBe("/login");
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
      next: "/files?kind=video",
      expired: "1",
    });
  });

  test("a refused change asks who is signed in before showing more", async () => {
    const [file] = library();
    const server = new FakeServer([file!], { pageSize: 9 });
    await openConsole(server, `/files?sel=${file!.id}`);
    server.answer("PATCH", `/api/files/${file!.id}`, () => problem(403));
    server.viewer = { ...ada, role: "member" };
    fireEvent.keyDown(document.body, { key: "i" });
    fireEvent.click(screen.getByRole("radio", { name: "Only you" }));
    await settle();
    expect(server.sent("GET", "/api/auth/me")).toHaveLength(1);
    // Now a member, so the library starts again from their own files.
    await waitFor(() =>
      expect(lists(server).at(-1)?.params.get("owner")).toBe("me"),
    );
  });
});

describe("keeping up", () => {
  beforeEach(() => void vi.useFakeTimers());

  test("coming back to the tab brings in what changed elsewhere", async () => {
    const server = new FakeServer([makeFile("old.zip")]);
    await openConsole(server);
    await pass(6_000);
    server.files = [makeFile("new.zip", { tags: ["fresh"] })];
    fireEvent.focus(window);
    await settle();
    expect(shownFiles()).toEqual(["new.zip"]);
    expect(screen.getByRole("link", { name: "fresh" })).toBeTruthy();
  });

  test("a hidden tab asks for nothing", async () => {
    const server = new FakeServer(library());
    await openConsole(server);
    server.requests.length = 0;
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    await pass(20_000);
    expect(server.requests).toEqual([]);
  });

  test("a new picture is asked for until its small copy is there", async () => {
    const photo = makeFile("new.png", { mime_type: "image/png" });
    const server = new FakeServer([photo]);
    await openConsole(server);
    await pass(5_100);
    expect(wholes(server).length).toBeGreaterThan(1);
    server.files = [{ ...photo, stored_image: { width: 640, height: 400 } }];
    await pass(2_600);
    expect(fileLink("new.png").querySelector("img")?.getAttribute("src")).toBe(
      `/raw/${photo.id}/thumbnail`,
    );
    const asked = wholes(server).length;
    await pass(20_000);
    expect(wholes(server)).toHaveLength(asked);
  });
});

test("a small picture that won't load gives way to the file's kind", async () => {
  await openConsole(
    new FakeServer([
      makeFile("photo.png", {
        mime_type: "image/png",
        stored_image: { width: 640, height: 400 },
      }),
    ]),
  );
  const picture = fileLink("photo.png").querySelector("img")!;
  fireEvent.error(picture);
  expect(fileLink("photo.png").querySelector("img")).toBeNull();
  expect(fileLink("photo.png").textContent).toBe("PNGphoto.png1 KB");
});

test("the link button copies the page link, and says when it can't", async () => {
  const [file] = library();
  await openConsole(new FakeServer([file!]));
  await press("Copy link to lock.png");
  expect(copied).toEqual([file!.preview_url]);
  expect(toast()).toBe("Link copied");
  // Copying is not opening.
  expect(screen.queryByRole("dialog")).toBeNull();

  navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
  await press("Copy link to lock.png");
  expect(toast()).toContain(file!.preview_url);
});

test("a tag count follows an upload in the scope that is on screen", async () => {
  const server = new FakeServer([], { viewer: sam });
  await openConsole(server);
  const upload = makeFile("a.txt", { owner_id: sam.id, tags: ["trip"] });
  const input = screen.getByLabelText("Choose files to upload");
  fireEvent.change(input, { target: { files: [new File(["1"], "a.txt")] } });
  const sheet = await screen.findByRole("dialog", { name: "Upload 1 file" });
  fireEvent.click(within(sheet).getByRole("button", { name: "Upload" }));
  server.files = [upload];
  FakeUpload.open[0]!.store(upload);
  await settle();
  expect(shownFiles()).toEqual(["a.txt"]);
  fireEvent.click(screen.getByRole("link", { name: "Tags" }));
  await settle();
  expect(screen.getByRole("link", { name: "trip, 1 file" })).toBeTruthy();
});
