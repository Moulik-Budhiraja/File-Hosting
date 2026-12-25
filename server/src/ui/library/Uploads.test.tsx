import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  openConsole,
  pass,
  prepareBrowser,
  settle,
  shownFiles,
  toast,
} from "@/testing/console";
import { publishSessionChange } from "@/lib/session-signal";
import { FakeServer, makeFile, sam } from "@/testing/fake-server";
import { FakeUpload } from "@/testing/fake-uploads";

beforeEach(() => void prepareBrowser());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const file = (name: string, size = 5) =>
  new File(["1".repeat(size)], name, { type: "text/plain" });

const choose = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText("Choose files to upload"), {
    target: { files },
  });

/** Drops things on the page. A folder is a File too, but only its entry knows. */
function drop(items: Array<File | { folder: string }>): void {
  const event = createEvent.drop(document.body);
  const all = items.map((item) => {
    const folder = "folder" in item;
    const entry = folder ? new File([], item.folder) : item;
    return {
      file: entry,
      item: {
        kind: "file",
        getAsFile: () => entry,
        webkitGetAsEntry: () => ({ isDirectory: folder, isFile: !folder }),
      },
    };
  });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: ["Files"],
      files: all.map((each) => each.file),
      items: all.map((each) => each.item),
    },
  });
  fireEvent(document.body, event);
}

const sheet = () => screen.queryByRole("dialog", { name: /^Upload \d/u });
const inSheet = () => within(sheet()!);
const start = () =>
  fireEvent.click(inSheet().getByRole("button", { name: "Upload" }));
const tray = () => within(screen.getByRole("region", { name: "Uploads" }));
const title = () => tray().getByRole("status").textContent;
const tagField = () => inSheet().getByLabelText<HTMLInputElement>("Tags");
const addTag = (text: string, how = "Enter") => {
  fireEvent.change(tagField(), { target: { value: text } });
  if (how) fireEvent.keyDown(tagField(), { key: how });
};
const chosenTags = () =>
  inSheet()
    .queryAllByRole("button", { name: /^Remove tag/u })
    .map((button) =>
      button.getAttribute("aria-label")!.slice("Remove tag ".length),
    );

describe("the upload sheet", () => {
  test("names, tags and access are sent with each file", async () => {
    await openConsole(new FakeServer([]));
    choose(file("a.txt"), file("b.txt"));
    expect(screen.getByRole("dialog", { name: "Upload 2 files" })).toBeTruthy();
    const name = inSheet().getByLabelText("Name for a.txt");
    await userEvent.clear(name);
    await userEvent.type(name, " 📷 été.txt ");
    addTag("trip");
    addTag("2026,", "");
    fireEvent.click(inSheet().getByRole("radio", { name: "Only you" }));
    start();
    expect(sheet()).toBeNull();
    expect(
      FakeUpload.all.map(({ method, params }) => [
        method,
        params.get("name"),
        params.getAll("tag"),
        params.get("visibility"),
      ]),
    ).toEqual([
      ["POST", "📷 été.txt", ["trip", "2026"], "private"],
      ["POST", "b.txt", ["trip", "2026"], "private"],
    ]);
  });

  test("anyone can open a file unless something else is chosen", async () => {
    await openConsole(new FakeServer([]));
    choose(file("a.txt"));
    expect(inSheet().getByRole("radio", { checked: true }).textContent).toBe(
      "Anyone",
    );
    start();
    expect(FakeUpload.all[0]!.params.get("visibility")).toBe("public");
  });

  test("inside a tag, new files get that tag", async () => {
    await openConsole(
      new FakeServer([makeFile("old.txt", { tags: ["trip"] })]),
      "/files?tag=trip",
    );
    choose(file("a.txt"));
    expect(chosenTags()).toEqual(["trip"]);
    fireEvent.keyDown(tagField(), { key: "Backspace" });
    expect(chosenTags()).toEqual([]);
    // Text still in the field when uploading counts as a tag.
    addTag("other", "");
    start();
    expect(FakeUpload.all[0]!.params.getAll("tag")).toEqual(["other"]);
  });

  test("known tags are offered with their own capitals and never twice", async () => {
    await openConsole(
      new FakeServer([makeFile("old.txt", { tags: ["Trip"] })]),
    );
    choose(file("a.txt"));
    addTag("tr", "");
    fireEvent.click(inSheet().getByRole("button", { name: "Trip" }));
    addTag("TRIP");
    addTag("trip,", "");
    expect(chosenTags()).toEqual(["Trip"]);
  });

  test("an empty or impossible tag is never added", async () => {
    await openConsole(new FakeServer([]));
    choose(file("a.txt"));
    addTag(" ,", "");
    expect(chosenTags()).toEqual([]);
    addTag(`${"x".repeat(70)},`, "");
    expect(chosenTags()).toEqual([]);
    expect(
      inSheet().getByRole<HTMLButtonElement>("button", { name: "Upload" })
        .disabled,
    ).toBe(true);
    addTag("a,b", "");
    expect(inSheet().getByText("Tags can't contain commas.")).toBeTruthy();
  });

  test("a file needs a name, and can be left out", async () => {
    await openConsole(new FakeServer([]));
    choose(file("a.txt"), file("b.txt"));
    fireEvent.change(inSheet().getByLabelText("Name for a.txt"), {
      target: { value: "  " },
    });
    expect(
      inSheet().getByRole<HTMLButtonElement>("button", { name: "Upload" })
        .disabled,
    ).toBe(true);
    fireEvent.click(inSheet().getByRole("button", { name: "Remove a.txt" }));
    expect(screen.getByRole("dialog", { name: "Upload 1 file" })).toBeTruthy();
    fireEvent.click(inSheet().getByRole("button", { name: "Remove b.txt" }));
    expect(sheet()).toBeNull();
    expect(FakeUpload.all).toEqual([]);
  });

  test("the same file can be chosen again after cancelling", async () => {
    await openConsole(new FakeServer([]));
    choose(file("a.txt"));
    fireEvent.click(inSheet().getByRole("button", { name: "Cancel" }));
    expect(sheet()).toBeNull();
    choose(file("a.txt"));
    expect(sheet()).toBeTruthy();
  });
});

describe("dropping", () => {
  const drag = (type: "dragEnter" | "dragLeave", types = ["Files"]) => {
    const event = createEvent[type](document.body);
    Object.defineProperty(event, "dataTransfer", { value: { types } });
    fireEvent(document.body, event);
  };

  test("files dragged over the page show where they will go", async () => {
    await openConsole(
      new FakeServer([makeFile("old.txt", { tags: ["trip"] })]),
      "/files?tag=trip",
    );
    drag("dragEnter");
    expect(screen.getByText("Drop to upload to trip")).toBeTruthy();
    // Passing over things inside the page is not leaving it.
    drag("dragEnter");
    drag("dragLeave");
    expect(screen.queryByText("Drop to upload to trip")).toBeTruthy();
    drag("dragLeave");
    expect(screen.queryByText("Drop to upload to trip")).toBeNull();
    // A link or text dragged around is nothing to upload.
    drag("dragEnter", ["text/plain"]);
    expect(screen.queryByText("Drop to upload to trip")).toBeNull();
  });

  test("dropped files open the sheet", async () => {
    await openConsole(new FakeServer([]));
    drag("dragEnter");
    drop([file("a.txt"), file("b.txt")]);
    expect(screen.getByRole("dialog", { name: "Upload 2 files" })).toBeTruthy();
    expect(screen.queryByText("Drop to upload")).toBeNull();
  });

  test("more files can be dropped while the first are being named", async () => {
    await openConsole(new FakeServer([]));
    drop([file("a.txt")]);
    fireEvent.change(inSheet().getByLabelText("Name for a.txt"), {
      target: { value: "renamed.txt" },
    });
    addTag("trip");
    drop([file("b.txt"), file("c.txt")]);
    expect(screen.getByRole("dialog", { name: "Upload 3 files" })).toBeTruthy();
    start();
    expect(
      FakeUpload.all.map(({ params }) => [
        params.get("name"),
        params.get("tag"),
      ]),
    ).toEqual([
      ["renamed.txt", "trip"],
      ["b.txt", "trip"],
      ["c.txt", "trip"],
    ]);
  });

  test("a folder is refused with a reason, files beside it are kept", async () => {
    await openConsole(new FakeServer([]));
    drop([{ folder: "holiday" }]);
    expect(sheet()).toBeNull();
    expect(toast()).toMatch(/folder/iu);
    drop([{ folder: "holiday" }, file("a.txt")]);
    expect(screen.getByRole("dialog", { name: "Upload 1 file" })).toBeTruthy();
    expect(inSheet().queryByLabelText("Name for holiday")).toBeNull();
  });
});

describe("while uploading", () => {
  const begin = async (...names: string[]) => {
    const server = new FakeServer([]);
    const view = await openConsole(server);
    choose(...names.map((name) => file(name, 10)));
    start();
    return { server, ...view };
  };

  test("progress covers all files, then the finished ones are in the list", async () => {
    vi.useFakeTimers();
    const { server } = await begin("a.txt", "b.txt");
    expect(title()).toBe("Uploading 1 of 2");
    const bar = () =>
      tray().getByRole("progressbar").getAttribute("aria-valuenow");
    expect(bar()).toBe("0");
    FakeUpload.all[0]!.progress(5);
    expect(bar()).toBe("25");
    for (const upload of FakeUpload.all) {
      const stored = makeFile(upload.params.get("name")!);
      server.files.push(stored);
      upload.store(stored);
    }
    await settle();
    expect(title()).toBe("2 files uploaded");
    expect(shownFiles()).toEqual(["a.txt", "b.txt"]);
    // It says so for a moment and goes away by itself.
    await pass(3_000);
    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  });

  test("what failed stays with its reason until it is sent again", async () => {
    vi.useFakeTimers();
    const { server } = await begin("a.txt", "b.txt", "c.txt");
    FakeUpload.all[0]!.store(makeFile("a.txt"));
    const asked = server.sent("GET", "/api/library").length;
    FakeUpload.all[1]!.lose();
    FakeUpload.all[2]!.answer(413);
    await pass(10_000);
    expect(title()).toBe("1 of 3 didn't upload, 1 of 3 not confirmed");
    // The list it says to check is up to date.
    expect(server.sent("GET", "/api/library").length).toBeGreaterThan(asked);
    const [lost, large] = tray().getAllByRole("listitem");
    expect(lost!.textContent).toContain("b.txt");
    expect(lost!.textContent).toContain("Check the list before retrying");
    expect(lost!.textContent).not.toMatch(/nothing was stored/iu);
    expect(large!.textContent).toContain("Too large");
    expect(within(large!).queryByRole("button")).toBeNull();
    fireEvent.click(within(lost!).getByRole("button", { name: "Retry" }));
    expect(FakeUpload.open.map((each) => each.params.get("name"))).toEqual([
      "b.txt",
    ]);
    FakeUpload.open[0]!.store(makeFile("b.txt"));
    await settle();
    expect(title()).toBe("1 of 3 didn't upload");
    fireEvent.click(tray().getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  });

  test("cancel stops the rest", async () => {
    await begin("a.txt", "b.txt");
    fireEvent.click(tray().getByRole("button", { name: "Cancel" }));
    expect(FakeUpload.all.map((each) => each.state)).toEqual([
      "aborted",
      "aborted",
    ]);
    expect(screen.queryByRole("region", { name: "Uploads" })).toBeNull();
  });

  test("closing the page is questioned only while something is uploading", async () => {
    await begin("a.txt");
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(true);
    FakeUpload.all[0]!.store(makeFile("a.txt"));
    await settle();
    expect(leave()).toBe(false);
  });

  test("progress shows over the settings, and signing out asks first", async () => {
    const { server, leaveTo } = await begin("a.txt");
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    await settle();
    expect(title()).toBe("Uploading 1 file");
    const signOut = () =>
      fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    signOut();
    const dialog = () =>
      within(screen.getByRole("dialog", { name: "Files are still uploading" }));
    fireEvent.click(dialog().getByRole("button", { name: "Stay signed in" }));
    expect(server.sent("POST", "/api/auth/logout")).toHaveLength(0);
    expect(FakeUpload.open).toHaveLength(1);
    signOut();
    fireEvent.click(
      dialog().getByRole("button", { name: "Stop and sign out" }),
    );
    await settle();
    expect(leaveTo).toHaveBeenCalledOnce();
    expect(FakeUpload.open).toHaveLength(0);
  });

  test("signing out asks first while changes are being saved", async () => {
    const file = makeFile("a.txt");
    const server = new FakeServer([file]);
    const { leaveTo } = await openConsole(server, `/files?sel=${file.id}`);
    const slow = server.hold("PATCH", `/api/files/${file.id}`);
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(screen.getByRole("radio", { name: "Only you" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await settle();
    fireEvent.click(screen.getByRole("link", { name: "Settings" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    const dialog = within(
      screen.getByRole("dialog", { name: "Changes are still being saved" }),
    );
    fireEvent.click(dialog.getByRole("button", { name: "Stay signed in" }));
    await settle();
    expect(server.sent("POST", "/api/auth/logout")).toHaveLength(0);
    slow.release();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(leaveTo).toHaveBeenCalledOnce();
  });

  test("an ended session goes to sign-in and never mentions a token", async () => {
    const { leaveTo } = await begin("a.txt");
    FakeUpload.all[0]!.answer(401, {
      error: { message: "A valid bearer token is required" },
    });
    await settle();
    expect(leaveTo.mock.calls[0]![0]).toMatch(/^\/login\?next=%2Ffiles/u);
    expect(document.body.textContent).not.toMatch(/bearer|token/iu);
    expect(tray().getByText(/session expired/iu)).toBeTruthy();
  });

  test("files not sent yet are never stored as the next person's", async () => {
    const { server } = await begin("a.txt", "b.txt", "c.txt", "d.txt");
    expect(FakeUpload.open).toHaveLength(3);
    const answer = server.hold("GET", "/api/auth/me");
    server.viewer = sam;
    act(() => publishSessionChange());
    await settle();
    FakeUpload.all[0]!.answer(201, makeFile("a.txt"));
    await settle();
    // The fourth has its turn, but whose file would it be?
    expect(FakeUpload.open).toHaveLength(2);
    answer.release();
    await settle();
    expect(FakeUpload.all.filter((each) => each.body !== null)).toHaveLength(3);
    expect(FakeUpload.open).toHaveLength(0);
  });

  test("signing out elsewhere stops uploads, and nothing keeps the page", async () => {
    const { server, leaveTo } = await begin("a.txt");
    server.viewer = null;
    act(() => publishSessionChange());
    await settle();
    expect(FakeUpload.open).toHaveLength(0);
    expect(leaveTo).toHaveBeenCalledOnce();
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
  });

  test("an upload goes on while the settings are open", async () => {
    await begin("a.txt");
    fireEvent.click(screen.getByRole("link", { name: /settings/iu }));
    await settle();
    expect(window.location.pathname).toBe("/account");
    expect(FakeUpload.open).toHaveLength(1);
  });
});
