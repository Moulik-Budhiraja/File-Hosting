import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { FileMetadata } from "@/lib/types";
import {
  clickFile,
  fileLink,
  goBack,
  openConsole,
  pickedFiles,
  prepareBrowser,
  settle,
  settleTyping,
  shownFiles,
} from "@/testing/console";
import { FakeServer, makeFile } from "@/testing/fake-server";

// Before and after, light and dark: files that show the same thing are one
// tile, one choice and one step in the viewer.

let copied: string[];
let downloads: Array<{ href: string; name: string }>;

beforeEach(() => {
  ({ copied, downloads } = prepareBrowser());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const picture = (name: string, extra: Partial<FileMetadata> = {}) =>
  makeFile(name, {
    mime_type: "image/png",
    tags: ["web"],
    stored_image: { width: 1600, height: 1000, version: "v1" },
    ...extra,
  });
/** Two rounds of screenshots and one on its own. */
const shots = () =>
  [
    "home-dark-after.png",
    "home-light-after.png",
    "home-dark-before.png",
    "home-light-before.png",
    "menu-after.png",
    "menu-before.png",
    "photo.png",
  ].map((name) => picture(name));
const named = (server: FakeServer, name: string) =>
  server.files.find((file) => file.name === name)!;

const key = async (key: string, init: KeyboardEventInit = {}) => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
  await settle();
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const inMenu = async (name: string) => {
  fireEvent.click(within(screen.getByRole("menu")).getByText(name));
  await settle();
};
const rightClick = (name: string) =>
  fireEvent.contextMenu(fileLink(name), { clientX: 40, clientY: 50 });
const items = () =>
  within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.firstChild!.textContent);
const opened = () => new URLSearchParams(window.location.search).get("sel");
const sides = () =>
  within(screen.getByRole("group", { name: "Before and after" }))
    .getAllByRole("button")
    .map(
      (each) =>
        `${each.textContent}${each.getAttribute("aria-pressed") === "true" ? "*" : ""}`,
    )
    .join(" ");

describe("in the grid", () => {
  test("files of one thing are one tile, which says what it holds", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    expect(shownFiles()).toEqual(["home", "menu", "photo.png"]);
    expect(fileLink("home").getAttribute("aria-label")).toBe(
      "home, before and after, 4 files",
    );
    expect(fileLink("photo.png").getAttribute("aria-label")).toBe("photo.png");
    // The newest state in light, and the one for a dark screen beside it.
    const tile = fileLink("home");
    const after = named(server, "home-light-after.png").id;
    const dark = named(server, "home-dark-after.png").id;
    expect(tile.querySelector("img")!.getAttribute("srcset")).toBe(
      `/raw/${after}/thumbnail?v=v1 320w, /raw/${after}/small?v=v1 768w, /raw/${after}/standard?v=v1 1600w`,
    );
    expect(tile.querySelector("source")!.media).toBe(
      "(prefers-color-scheme: dark)",
    );
    expect(tile.querySelector("source")!.srcset).toContain(`/raw/${dark}/`);
    expect(tile.getAttribute("href")).toBe(`/files?sel=${after}`);
  });

  test("the strictest access of its files is on the tile", async () => {
    await openConsole(
      new FakeServer([
        picture("home-after.png"),
        picture("home-before.png", { visibility: "private" }),
      ]),
    );
    expect(fileLink("home").getAttribute("aria-label")).toBe(
      "home, before and after, 2 files, Only you and admins",
    );
  });

  test("choosing one chooses all its files", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    clickFile("home", { metaKey: true });
    const bar = within(screen.getByRole("toolbar"));
    expect(bar.getByRole("status").textContent).toBe("4 files selected");
    clickFile("photo.png", { shiftKey: true });
    expect(pickedFiles()).toEqual(["home", "menu", "photo.png"]);
    expect(bar.getByRole("status").textContent).toBe("7 files selected");
    fireEvent.click(bar.getByRole("button", { name: "Copy links" }));
    await settle();
    expect(copied[0]!.split("\n")).toHaveLength(7);
    clickFile("home");
    expect(pickedFiles()).toEqual(["menu", "photo.png"]);
  });

  test("the delete key on it means every file of it", async () => {
    await openConsole(new FakeServer(shots()));
    fileLink("menu").focus();
    await key("Delete");
    expect(
      screen.getByRole("dialog", { name: "Delete 2 files?" }),
    ).toBeTruthy();
  });

  test("a right click offers links, a comparison and a table", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    rightClick("home");
    expect(screen.getByRole("menu", { name: "home" })).toBeTruthy();
    expect(items()).toEqual([
      "Open",
      "Copy link",
      "Copy comparison link",
      "Copy 4 links",
      "Copy as Markdown table",
      "Download 4 files",
      "Select",
      "Tags",
      "Access",
      "Delete 4 files",
    ]);
    await inMenu("Copy comparison link");
    const [after, before] = ["home-light-after.png", "home-light-before.png"];
    expect(copied).toEqual([
      `${named(server, after!).preview_url}?before=${named(server, before!).id}`,
    ]);
    rightClick("home");
    await inMenu("Copy as Markdown table");
    const cell = (name: string) => {
      const file = named(server, name);
      return `[![${name}](${file.raw_url})](${file.preview_url})`;
    };
    expect(copied[1]!.split("\n")).toEqual([
      "| Before | After |",
      "| --- | --- |",
      `| ${cell("home-light-before.png")} | ${cell("home-light-after.png")} |`,
      `| ${cell("home-dark-before.png")} | ${cell("home-dark-after.png")} |`,
    ]);
    rightClick("home");
    await inMenu("Download 4 files");
    expect(downloads).toHaveLength(4);
    // A single picture has none of these.
    rightClick("photo.png");
    expect(items()).not.toContain("Copy comparison link");
    expect(items()).not.toContain("Copy as Markdown table");
  });

  test("a search finds each of them and shows the one it found", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    const search = async (value: string) => {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
      await settleTyping();
    };
    await search("menu-before");
    const captions = () =>
      [...document.querySelectorAll(".tile-caption")].map(
        (each) => each.textContent,
      );
    expect(captions()).toEqual(["menu-before.png"]);
    await search("home");
    expect(captions()).toEqual(["home-light-after.png"]);
    await search("dark-before");
    clickFile("home-dark-before.png");
    await settle();
    expect(opened()).toBe(named(server, "home-dark-before.png").id);
  });
});

test("a picture that was on the screen stays while a sharper copy loads", async () => {
  const server = new FakeServer([
    picture("menu-after.png"),
    picture("menu-before.png"),
    picture("photo.png", { tags: ["other"] }),
  ]);
  await openConsole(server);
  const frameOf = (name: string) =>
    fileLink(name).querySelector<HTMLElement>(".picture-frame")!;
  const known = (name: string) =>
    frameOf(name).style.getPropertyValue("--known");
  const load = (name: string, currentSrc: string) => {
    const image = frameOf(name).querySelector("img")!;
    Object.defineProperty(image, "currentSrc", { value: currentSrc });
    fireEvent.load(image);
  };
  expect(known("menu")).toBe("");
  load("menu", "https://files.example.test/raw/small");
  expect(known("menu")).toBe("");

  fireEvent.click(screen.getByRole("link", { name: "web" }));
  await settle();
  expect(known("menu")).toBe('url("https://files.example.test/raw/small")');
  // Under a picture one can see through, it would show for ever.
  load("menu", "https://files.example.test/raw/standard");
  expect(known("menu")).toBe("");
});

describe("in the viewer", () => {
  const atOf = () =>
    document
      .querySelector<HTMLElement>(".stage-frame")!
      .style.getPropertyValue("--at");

  test("before and after open side by side, with a line that moves", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    clickFile("menu");
    await settle();
    expect(screen.getByRole("dialog", { name: "menu" })).toBeTruthy();
    expect(sides()).toBe("Before Compare* After");
    expect(
      screen
        .getAllByRole("img", { name: /./u })
        .map((image) => image.getAttribute("alt")),
    ).toEqual(["menu-after.png", "menu-before.png"]);
    expect(atOf()).toBe("50%");

    const handle = screen.getByRole("slider");
    handle.focus();
    await key("ArrowRight");
    expect(handle.getAttribute("aria-valuenow")).toBe("54");
    expect(atOf()).toBe("54%");
    // On the line, an arrow moves the line and not to another file.
    expect(screen.getByRole("dialog", { name: "menu" })).toBeTruthy();
  });

  test("a finger takes the line where it is, and swipes everywhere else", async () => {
    await openConsole(new FakeServer(shots()));
    clickFile("menu");
    await settle();
    const frame = document.querySelector<HTMLElement>(".stage-frame")!;
    frame.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    const surface = screen.getByRole("button", { name: "Zoom in" });
    surface.setPointerCapture = () => undefined;
    const at = (clientX: number, more = {}) => ({
      clientX,
      clientY: 150,
      button: 0,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      ...more,
    });
    const swipe = (from: number, to: number, more = {}) => {
      const touches = (x: number) => [{ clientX: x, clientY: 150 }];
      fireEvent.pointerDown(surface, at(from));
      fireEvent.touchStart(surface, { touches: touches(from) });
      fireEvent.pointerMove(surface, at(to));
      if (Object.keys(more).length > 0)
        fireEvent.pointerDown(surface, at(from + 90, more));
      fireEvent.pointerUp(surface, at(to));
      fireEvent.touchEnd(surface, { changedTouches: touches(to) });
    };
    // On the line, which is in the middle.
    swipe(210, 100);
    expect(atOf()).toBe("25%");
    expect(screen.getByRole("dialog", { name: "menu" })).toBeTruthy();
    // A second finger is there to zoom the page, and puts the line back.
    swipe(100, 300, { pointerId: 2, isPrimary: false });
    expect(atOf()).toBe("25%");
    // Away from the line.
    swipe(330, 220);
    await settle();
    expect(screen.queryByRole("dialog", { name: "menu" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "photo.png" })).toBeTruthy();
  });

  test("the line stays under the finger, unless it was the page that moved", async () => {
    await openConsole(new FakeServer(shots()));
    clickFile("menu");
    await settle();
    const frame = document.querySelector<HTMLElement>(".stage-frame")!;
    frame.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    const surface = screen.getByRole("button", { name: "Zoom in" });
    const handle = screen.getByRole("slider");
    for (const element of [surface, handle])
      element.setPointerCapture = () => undefined;
    const at = (clientX: number, clientY = 150) => ({
      clientX,
      clientY,
      button: 0,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
    });
    // The handle, taken 20 pixels from its middle.
    fireEvent.pointerDown(handle, at(220));
    fireEvent.pointerUp(handle, at(220));
    expect(atOf()).toBe("50%");
    fireEvent.pointerDown(handle, at(220));
    fireEvent.pointerMove(handle, at(320));
    fireEvent.pointerUp(handle, at(320));
    expect(atOf()).toBe("75%");
    // Up and a little to the side is a scroll.
    fireEvent.pointerDown(surface, at(300));
    fireEvent.pointerMove(surface, at(290, 120));
    fireEvent.pointerUp(surface, at(290, 120));
    expect(atOf()).toBe("75%");
    // The browser took over, so nothing came of it.
    fireEvent.pointerDown(surface, at(300));
    fireEvent.pointerMove(surface, at(200));
    expect(atOf()).toBe("50%");
    fireEvent.pointerCancel(surface, at(200));
    expect(atOf()).toBe("75%");
  });

  test("another side chosen while the line is held shows all of that side", async () => {
    await openConsole(new FakeServer(shots()));
    clickFile("menu");
    await settle();
    const frame = document.querySelector<HTMLElement>(".stage-frame")!;
    frame.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    const surface = screen.getByRole("button", { name: "Zoom in" });
    surface.setPointerCapture = () => undefined;
    const at = (clientX: number) => ({
      clientX,
      clientY: 150,
      button: 0,
      pointerId: 1,
    });
    fireEvent.pointerDown(surface, at(200));
    fireEvent.pointerMove(surface, at(300));
    expect(atOf()).toBe("75%");
    await key("ArrowDown");
    expect(sides()).toBe("Before Compare After*");
    fireEvent.pointerMove(surface, at(320));
    fireEvent.pointerUp(surface, at(320));
    expect(atOf()).toBe("0%");
    expect(frame.dataset.dragging).toBeUndefined();
  });

  test("a double tap zooms in once", async () => {
    await openConsole(new FakeServer(shots()));
    clickFile("menu");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeTruthy();
  });

  test("dragging moves the line without choosing or zooming", async () => {
    await openConsole(new FakeServer(shots()));
    clickFile("menu");
    await settle();
    const frame = document.querySelector<HTMLElement>(".stage-frame")!;
    frame.getBoundingClientRect = () => new DOMRect(100, 0, 1000, 600);
    const surface = screen.getByRole("button", { name: "Zoom in" });
    surface.setPointerCapture = () => undefined;
    const at = (clientX: number) => ({
      clientX,
      clientY: 300,
      button: 0,
      pointerId: 1,
    });
    fireEvent.pointerDown(surface, at(600));
    fireEvent.pointerMove(surface, at(850));
    expect(atOf()).toBe("75%");
    // Past the edge it stays at the edge.
    fireEvent.pointerMove(surface, at(5000));
    expect(atOf()).toBe("100%");
    fireEvent.pointerMove(surface, at(350));
    fireEvent.pointerUp(surface, at(350));
    fireEvent.click(surface, at(350));
    expect(atOf()).toBe("25%");
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeTruthy();
    // A press that stays put is a click, and that zooms.
    fireEvent.pointerDown(surface, at(350));
    fireEvent.pointerMove(surface, at(352));
    fireEvent.pointerUp(surface, at(352));
    fireEvent.click(surface, at(352));
    expect(screen.getByRole("button", { name: "Zoom out" })).toBeTruthy();
    expect(atOf()).toBe("25%");
  });

  test("up and down go between before, both and after, and that stays for the next", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    clickFile("home");
    await settle();
    await key("ArrowUp");
    expect(sides()).toBe("Before* Compare After");
    expect(opened()).toBe(named(server, "home-light-before.png").id);
    expect(
      screen.getByRole("dialog", { name: "home-light-before.png" }),
    ).toBeTruthy();
    await key("ArrowUp");
    expect(sides()).toBe("Before* Compare After");
    // The next set opens on the same side.
    await key("ArrowRight");
    expect(sides()).toBe("Before* Compare After");
    expect(opened()).toBe(named(server, "menu-before.png").id);
    await key("ArrowDown");
    expect(sides()).toBe("Before Compare* After");
    await key("ArrowDown");
    expect(sides()).toBe("Before Compare After*");
    // One picture has no sides, and the choice is still there after it.
    await key("ArrowRight");
    expect(
      screen.queryByRole("group", { name: "Before and after" }),
    ).toBeNull();
    await key("ArrowLeft");
    expect(sides()).toBe("Before Compare After*");
    // All of this was one step.
    await goBack();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("a dark screen stays dark past a picture that comes in one look", async () => {
    vi.stubGlobal("matchMedia", (media: string) => ({
      matches: media.includes("dark"),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const server = new FakeServer([
      picture("photo.png"),
      picture("home-dark.png"),
      picture("home-light.png"),
      // Only in light can this one be compared.
      picture("menu-dark-after.png"),
      picture("menu-light-after.png"),
      picture("menu-light-before.png"),
      picture("list-dark.png"),
      picture("list-light.png"),
    ]);
    await openConsole(server);
    clickFile("photo.png");
    await settle();
    const seen: string[] = [];
    for (let step = 0; step < 3; step += 1) {
      await key("ArrowRight");
      seen.push(server.files.find((file) => file.id === opened())!.name);
    }
    expect(seen).toEqual([
      "home-dark.png",
      "menu-light-after.png",
      "list-dark.png",
    ]);
    await press("Light");
    await key("ArrowLeft");
    await key("ArrowLeft");
    expect(opened()).toBe(named(server, "home-light.png").id);
  });

  test("the menu offers what the shortcut copies first", async () => {
    await openConsole(new FakeServer(shots()));
    clickFile("menu");
    await settle();
    await press("More");
    const items = () =>
      screen
        .getAllByRole("menuitem")
        .filter((item) => item.hasAttribute("aria-keyshortcuts"))
        .map((item) => [
          item.textContent,
          item.getAttribute("aria-keyshortcuts"),
        ]);
    expect(items()).toEqual([["Copy comparison link⌘C", "Meta+C"]]);
    await key("Escape");
    await press("After");
    await press("More");
    expect(items()).toEqual([["Copy link⌘C", "Meta+C"]]);
  });

  test("showing one side is remembered for the next visit", async () => {
    const server = new FakeServer(shots());
    const first = await openConsole(server);
    clickFile("menu");
    await settle();
    await press("After");
    first.unmount();
    await openConsole(server);
    clickFile("home");
    await settle();
    expect(sides()).toBe("Before Compare After*");
  });

  test("light and dark switch in place, and stay for the next", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    clickFile("home");
    await settle();
    await press("Dark");
    expect(sides()).toBe("Before Compare* After");
    expect(opened()).toBe(named(server, "home-dark-after.png").id);
    expect(
      screen
        .getAllByRole("img", { name: /./u })
        .map((image) => image.getAttribute("alt")),
    ).toEqual(["home-dark-after.png", "home-dark-before.png"]);
    // This one only has one look, and that is what shows.
    await key("ArrowRight");
    expect(opened()).toBe(named(server, "menu-after.png").id);
  });

  test("the link that is copied is of what is on screen", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    clickFile("menu");
    await settle();
    const after = named(server, "menu-after.png");
    const before = named(server, "menu-before.png");
    await press("Copy link");
    await press("Before");
    await key("c", { metaKey: true });
    expect(copied).toEqual([
      `${after.preview_url}?before=${before.id}`,
      before.preview_url,
    ]);
  });

  test("details are about the file, and its access and tags about all of them", async () => {
    const server = new FakeServer([
      picture("menu-after.png"),
      picture("menu-before.png", { visibility: "private" }),
    ]);
    await openConsole(server);
    clickFile("menu");
    await settle();
    await key("i");
    const panel = within(screen.getByRole("region", { name: "File details" }));
    expect(panel.getByRole("heading").textContent).toBe("menu-after.png");
    expect(panel.getByText("1 of 2 files")).toBeTruthy();
    // They don't agree, so none is chosen.
    expect(panel.queryByRole("radio", { checked: true })).toBeNull();
    fireEvent.click(panel.getByRole("radio", { name: "Signed in" }));
    await settle();
    expect(server.files.map((file) => file.visibility)).toEqual([
      "protected",
      "protected",
    ]);
    fireEvent.click(panel.getByRole("button", { name: "Remove tag web" }));
    await settle();
    expect(server.files.map((file) => file.tags)).toEqual([[], []]);
    await key("i");
    expect(screen.queryByRole("region", { name: "File details" })).toBeNull();
  });

  test("one of them can be deleted alone, and the other stays open", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    clickFile("menu");
    await settle();
    await press("Before");
    await press("More");
    await inMenu("Delete this file");
    fireEvent.change(screen.getByLabelText("Type menu-before.png to confirm"), {
      target: { value: "menu-before.png" },
    });
    await press("Delete file");
    expect(screen.getByRole("dialog", { name: "menu-after.png" })).toBeTruthy();
    expect(
      screen.queryByRole("group", { name: "Before and after" }),
    ).toBeNull();
  });

  test("a page that got longer is next to what it was, with no line between", async () => {
    const files = [
      picture("menu-after.png", {
        stored_image: { width: 1600, height: 1800, version: "v1" },
      }),
      picture("menu-before.png"),
    ];
    const server = new FakeServer(files);
    for (const { id } of files)
      server.onlyAlone.set(id, { dimensions: { width: 2880, height: 1800 } });
    await openConsole(server);
    clickFile("menu");
    await settle();
    const shown = () =>
      [...document.querySelectorAll(".stage figure")].map(
        (figure) =>
          `${figure.querySelector("figcaption")!.textContent}: ${within(
            figure as HTMLElement,
          )
            .getByRole("img")
            .getAttribute("alt")}`,
      );
    expect(sides()).toBe("Before Compare* After");
    expect(shown()).toEqual([
      "Before: menu-before.png",
      "After: menu-after.png",
    ]);
    expect(screen.queryByRole("slider")).toBeNull();
    // Both zoom as one, to what was pointed at in the newer one.
    const [older, newer] =
      document.querySelectorAll<HTMLElement>(".stage-frame");
    for (const [frame, left] of [
      [older!, 0],
      [newer!, 1024],
    ] as const)
      Object.defineProperties(frame, {
        offsetLeft: { value: left },
        offsetTop: { value: 30 },
        offsetWidth: { value: 1000 },
        offsetHeight: { value: 2000 },
      });
    const zoomIn = screen.getAllByRole("button", { name: "Zoom in" })[1]!;
    zoomIn.getBoundingClientRect = () => new DOMRect(600, 100, 400, 800);
    const scrolled = vi.spyOn(Element.prototype, "scrollTo");
    fireEvent.click(zoomIn, { clientX: 900, clientY: 300 });
    expect(scrolled.mock.calls.at(-1)).toEqual([1024 + 750, 30 + 500]);
    expect(screen.getAllByRole("button", { name: "Zoom out" })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Zoom out" })[1]!);

    await press("Copy link");
    expect(copied).toEqual([`${files[0]!.preview_url}?before=${files[1]!.id}`]);
    // The list doesn't say how large the originals are. Zoomed in, every pixel
    // of them should show.
    expect(newer!.style.getPropertyValue("--natural")).toBe("2880px");
    expect(older!.style.getPropertyValue("--natural")).toBe("2880px");
    await press("Before");
    expect(sides()).toBe("Before* Compare After");
    expect(shown()).toEqual([]);
    await press("Compare");
    expect(shown()).toHaveLength(2);
  });

  test("two of another shape are shown one at a time", async () => {
    await openConsole(
      new FakeServer([
        picture("menu-after.png"),
        picture("menu-before.png", {
          stored_image: { width: 700, height: 1200, version: "v1" },
        }),
      ]),
    );
    clickFile("menu");
    await settle();
    expect(sides()).toBe("Before After*");
    expect(screen.queryByRole("slider")).toBeNull();
  });

  test("the strip leads to everything uploaded along with it", async () => {
    const server = new FakeServer([
      ...shots(),
      picture("other.png", { tags: ["app"] }),
    ]);
    await openConsole(server);
    clickFile("menu");
    await settle();
    const strip = () =>
      within(document.querySelector<HTMLElement>(".viewer-strip")!)
        .getAllByRole("button")
        .map((each) =>
          [
            each.getAttribute("aria-label"),
            each.getAttribute("aria-current") && "*",
          ].join(""),
        );
    expect(strip()).toEqual(["home", "menu*", "photo.png"]);
    await press("photo.png");
    expect(strip()).toEqual(["home", "menu", "photo.png*"]);
    await key("ArrowRight");
    expect(screen.getByRole("dialog", { name: "other.png" })).toBeTruthy();
    expect(document.querySelector(".viewer-strip")).toBeNull();
  });
});

describe("with a finger", () => {
  beforeEach(() =>
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }),
  );
  const touch = (type: "pointerDown" | "pointerMove", x = 50) => {
    const event = new MouseEvent(type.toLowerCase(), {
      bubbles: true,
      clientX: x,
      clientY: 50,
    });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    fireEvent(fileLink("menu"), event);
  };
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  test("holding a tile chooses it, and lifting off doesn't open or undo that", async () => {
    await openConsole(new FakeServer(shots()));
    touch("pointerDown");
    wait(300);
    expect(pickedFiles()).toEqual([]);
    wait(200);
    expect(pickedFiles()).toEqual(["menu"]);
    // Phones ask for a menu at the same moment.
    fireEvent.contextMenu(fileLink("menu"));
    expect(screen.queryByRole("menu")).toBeNull();
    clickFile("menu");
    expect(pickedFiles()).toEqual(["menu"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    // The next tap chooses as usual.
    clickFile("photo.png");
    expect(pickedFiles()).toEqual(["menu", "photo.png"]);
  });

  test("scrolling away from a tile chooses nothing", async () => {
    await openConsole(new FakeServer(shots()));
    touch("pointerDown");
    wait(200);
    touch("pointerMove", 80);
    wait(1_000);
    expect(pickedFiles()).toEqual([]);
  });
});

test("only the tiles near the screen are drawn, and scrolling brings in the rest", async () => {
  const server = new FakeServer(
    Array.from({ length: 400 }, (_, index) =>
      picture(`shot ${index}x.png`, { tags: [`tag${index % 40}`] }),
    ).sort((a, b) => a.tags[0]!.localeCompare(b.tags[0]!)),
  );
  await openConsole(server);
  const first = shownFiles();
  expect(first.length).toBeGreaterThan(5);
  expect(first.length).toBeLessThan(120);
  const grid = document.querySelector<HTMLElement>(".shelves")!;
  const height = () =>
    Number.parseFloat(grid.style.paddingTop || "0") +
    Number.parseFloat(grid.style.paddingBottom || "0");
  expect(height()).toBeGreaterThan(3_000);
  grid.getBoundingClientRect = () => new DOMRect(0, -5_000, 1392, 9_000);
  fireEvent.scroll(window);
  const later = shownFiles();
  expect(later.length).toBeGreaterThan(5);
  expect(later.some((name) => first.includes(name))).toBe(false);
  expect(Number.parseFloat(grid.style.paddingTop)).toBeGreaterThan(2_000);
});

test("of hundreds of files from one day, only some are drawn", async () => {
  await openConsole(
    new FakeServer(
      Array.from({ length: 500 }, (_, index) => picture(`shot ${index}x.png`)),
    ),
    "/files?tag=web",
  );
  const first = shownFiles();
  expect(first.length).toBeGreaterThan(5);
  expect(first.length).toBeLessThan(90);
  const grid = document.querySelector<HTMLElement>(".shelves")!;
  grid.getBoundingClientRect = () => new DOMRect(0, -6_000, 1392, 20_000);
  fireEvent.scroll(window);
  const later = shownFiles();
  expect(later.length).toBeGreaterThan(5);
  expect(later.length).toBeLessThan(90);
  expect(later.some((name) => first.includes(name))).toBe(false);
});

describe("the tags page", () => {
  test("shows every tag with its newest pictures and leads to its files", async () => {
    const server = new FakeServer([
      ...shots(),
      makeFile("notes.txt", { mime_type: "text/plain", tags: ["docs"] }),
      makeFile("loose.zip"),
    ]);
    await openConsole(server, "/tags");
    const cards = within(screen.getByRole("main")).getAllByRole("link");
    expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual([
      "web, 7 files",
      "docs, 1 file",
      "Untagged, 1 file",
    ]);
    expect(cards[0]!.querySelectorAll("img")).toHaveLength(3);
    expect(cards[1]!.textContent).toBe("TXTdocsToday");
    expect(document.title).toBe("Tags");
    fireEvent.click(cards[0]!);
    await settle();
    expect(window.location.pathname + window.location.search).toBe(
      "/files?tag=web",
    );
    expect(shownFiles()).toEqual(["home", "menu", "photo.png"]);
    await goBack();
    expect(window.location.pathname).toBe("/tags");
    expect(shownFiles()).toEqual([]);
  });

  test("a word typed there searches the files", async () => {
    await openConsole(new FakeServer(shots()), "/tags");
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "photo" },
    });
    await settleTyping();
    expect(window.location.pathname + window.location.search).toBe(
      "/files?q=photo",
    );
    expect(shownFiles()).toEqual(["photo.png"]);
  });

  test("without any files it says so", async () => {
    await openConsole(new FakeServer([]), "/tags");
    expect(screen.getByRole("heading", { name: "No tags" })).toBeTruthy();
  });
});

test("a search for part of several tags lists them above the files", async () => {
  await openConsole(
    new FakeServer([
      picture("a.png", { tags: ["web-home"] }),
      picture("b.png", { tags: ["web-menu"] }),
      picture("c.png", { tags: ["app"] }),
    ]),
    "/files?q=web",
  );
  const tags = within(screen.getByRole("list", { name: "Tags" }));
  expect(tags.getAllByRole("link").map((link) => link.textContent)).toEqual([
    "web-home",
    "web-menu",
  ]);
  fireEvent.click(tags.getAllByRole("link")[1]!);
  await settle();
  expect(window.location.search).toBe("?tag=web-menu");
  expect(shownFiles()).toEqual(["b.png"]);
});

describe("under the pointer", () => {
  beforeEach(() =>
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }),
  );
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const point = (
    name: string,
    type: "pointerover" | "pointerleave",
    x = 60,
  ) => {
    const tile = fileLink(name);
    const event = new MouseEvent(type, { bubbles: true, clientX: x });
    Object.defineProperty(event, "pointerType", { value: "mouse" });
    fireEvent(
      type === "pointerleave" ? tile.closest(".library-body")! : tile,
      event,
    );
  };
  const live = (name: string) => fileLink(name).querySelector(".tile-live")!;
  beforeEach(() => {
    HTMLImageElement.prototype.decode = async () => undefined;
    HTMLMediaElement.prototype.pause = () => undefined;
    HTMLMediaElement.prototype.load = () => undefined;
  });

  test("a set shows how it was before, up to the pointer", async () => {
    const server = new FakeServer(shots());
    await openConsole(server);
    const tile = fileLink("menu").closest<HTMLElement>("li")!;
    tile.getBoundingClientRect = () => new DOMRect(0, 0, 240, 150);
    point("menu", "pointerover");
    // Passing over it starts nothing.
    expect(live("menu").childElementCount).toBe(0);
    wait(150);
    expect(live("menu").querySelector("img")!.getAttribute("src")).toBe(
      `/raw/${named(server, "menu-before.png").id}/small?v=v1`,
    );
    expect(tile.style.getPropertyValue("--at")).toBe("25.00%");
    point("menu", "pointerleave");
    wait(400);
    expect(live("menu").childElementCount).toBe(0);
  });

  test("a video and an animation play, and stop when it leaves", async () => {
    const [video, moving] = [
      picture("run.mp4", { mime_type: "video/mp4" }),
      picture("spin.gif", { mime_type: "image/gif" }),
    ];
    await openConsole(new FakeServer([video, moving]));
    point("run.mp4", "pointerover");
    wait(150);
    const player = live("run.mp4").querySelector("video")!;
    expect(player.getAttribute("src")).toBe(`/raw/${video.id}?v=v1`);
    expect(player.muted).toBe(true);
    point("spin.gif", "pointerover");
    wait(400);
    expect(live("run.mp4").childElementCount).toBe(0);
    // Its download ends with it.
    expect(player.hasAttribute("src")).toBe(false);
    expect(live("spin.gif").querySelector("img")!.getAttribute("src")).toBe(
      `/raw/${moving.id}?v=v1`,
    );
  });

  test("nothing plays for someone who asked for less motion", async () => {
    window.matchMedia = (media) =>
      Object.assign(new EventTarget(), {
        media,
        matches: media.includes("reduced-motion"),
      }) as MediaQueryList;
    await openConsole(
      new FakeServer([picture("run.mp4", { mime_type: "video/mp4" })]),
    );
    point("run.mp4", "pointerover");
    wait(400);
    expect(live("run.mp4").childElementCount).toBe(0);
  });
});
