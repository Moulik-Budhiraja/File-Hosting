import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import LoginPage from "@/app/login/page";
import { SESSION_MARKER_KEY } from "@/lib/auth-context";
import { publishSessionChange } from "@/lib/session-signal";
import {
  clickFile,
  fileLink,
  goBack,
  openConsole,
  pass,
  prepareBrowser,
  settle,
  shownFiles,
} from "@/testing/console";
import { FakeServer, makeFile, problem } from "@/testing/fake-server";
import { FakeUpload } from "@/testing/fake-uploads";

// What the page says and shows when something else gets in between: another
// tab or device, a lost connection, the end of the session, or Back.

beforeEach(() => void prepareBrowser());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const many = (count: number) =>
  Array.from({ length: count }, (_, index) => makeFile(`${index}.zip`));
const lost = () => Promise.reject(new TypeError("Failed to fetch"));
const said = () => document.querySelector(".toast")?.textContent ?? "";
const UNSAVED = "Some changes or uploads may not have been saved.";

function upload(...names: string[]) {
  fireEvent.change(screen.getByLabelText("Choose files to upload"), {
    target: { files: names.map((name) => new File(["1234567890"], name)) },
  });
  const sheet = within(screen.getByRole("dialog", { name: /^Upload \d/u }));
  fireEvent.click(sheet.getByRole("button", { name: "Upload" }));
}

async function makePrivate() {
  fireEvent.click(
    within(screen.getByRole("toolbar")).getByRole("button", { name: "Access" }),
  );
  await settle();
  fireEvent.click(
    screen.getByRole("menuitemradio", { name: "Only you and admins" }),
  );
  await settle();
}

async function makeAllPrivate() {
  fireEvent.keyDown(document.body, { key: "a", metaKey: true });
  await makePrivate();
}

describe("the session ends with work under way", () => {
  /** The page the person is sent to. */
  async function openSignIn(address: string) {
    cleanup();
    render(
      await LoginPage({
        searchParams: Promise.resolve(
          Object.fromEntries(new URLSearchParams(address.split("?")[1])),
        ),
      }),
    );
  }

  test("signed out on another tab, sign-in says that changes were cut off", async () => {
    const files = many(20);
    const server = new FakeServer(files);
    const { leaveTo } = await openConsole(server);
    for (const each of files) server.hold("PATCH", `/api/files/${each.id}`);
    await makeAllPrivate();
    expect(server.sent("PATCH")).toHaveLength(6);
    window.localStorage.removeItem(SESSION_MARKER_KEY);
    server.viewer = null;
    act(() => publishSessionChange());
    await settle();
    expect(leaveTo).toHaveBeenCalledOnce();
    // The page can be left without another question, and sends nothing more.
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
    expect(server.sent("PATCH")).toHaveLength(6);
    await openSignIn(leaveTo.mock.calls[0]![0]);
    expect(screen.getByText(UNSAVED)).toBeTruthy();
  });

  test("so does the change that finds out", async () => {
    const server = new FakeServer(many(20));
    const { leaveTo } = await openConsole(server);
    server.viewer = null;
    await makeAllPrivate();
    expect(leaveTo).toHaveBeenCalledOnce();
    await openSignIn(leaveTo.mock.calls[0]![0]);
    expect(screen.getByText("Session expired.")).toBeTruthy();
    expect(screen.getByText(UNSAVED)).toBeTruthy();
  });

  test("and uploads, those that find out included", async () => {
    const server = new FakeServer([]);
    const { leaveTo } = await openConsole(server);
    upload("a.txt");
    server.viewer = null;
    FakeUpload.open[0]!.answer(401, { error: { message: "No session" } });
    await settle();
    await openSignIn(leaveTo.mock.calls[0]![0]);
    expect(screen.getByText(UNSAVED)).toBeTruthy();
  });

  test("with nothing under way, sign-in says nothing of the kind", async () => {
    const server = new FakeServer(many(1));
    const { leaveTo } = await openConsole(server);
    server.viewer = null;
    act(() => publishSessionChange());
    await settle();
    await openSignIn(leaveTo.mock.calls[0]![0]);
    expect(screen.queryByText(UNSAVED)).toBeNull();
  });
});

describe("a failure is seen", () => {
  test("after coming back to the tab", async () => {
    vi.useFakeTimers();
    const file = makeFile("a.zip");
    const server = new FakeServer([file]);
    await openConsole(server, `/files?sel=${file.id}`);
    const slow = server.hold("PATCH", `/api/files/${file.id}`);
    fireEvent.keyDown(document.body, { key: "i" });
    fireEvent.click(screen.getByRole("radio", { name: "Only you" }));
    await settle();
    let state: DocumentVisibilityState = "hidden";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => state,
    );
    fireEvent(document, new Event("visibilitychange"));
    slow.release(problem(409, "Locked"));
    await settle();
    expect(said()).toBe("Locked.");
    await pass(60_000);
    state = "visible";
    fireEvent(document, new Event("visibilitychange"));
    await settle();
    expect(said()).toBe("Locked.");
    await pass(5_000);
    expect(said()).toBe("");
  });

  test("for its whole time, also when the last one read the same", async () => {
    vi.useFakeTimers();
    const server = new FakeServer(many(2));
    server.answer(
      "PATCH",
      () => true,
      () => problem(409, "Locked"),
    );
    await openConsole(server);
    clickFile("0.zip", { metaKey: true });
    await makePrivate();
    clickFile("0.zip", { metaKey: true });
    await pass(4_900);
    clickFile("1.zip", { metaKey: true });
    await makePrivate();
    await pass(4_900);
    expect(said()).toBe("Locked.");
  });

  test("and good news does not cover it up", async () => {
    vi.useFakeTimers();
    const server = new FakeServer(many(2));
    server.answer(
      "PATCH",
      () => true,
      () => problem(409, "Locked"),
    );
    await openConsole(server);
    await makeAllPrivate();
    const told = "2 of 2 files weren't changed. Locked.";
    expect(said()).toBe(told);
    fireEvent.click(screen.getByRole("button", { name: "Copy links" }));
    await settle();
    expect(said()).toBe(told);
    await pass(5_000);
    fireEvent.click(screen.getByRole("button", { name: "Copy links" }));
    await settle();
    expect(said()).toBe("2 links copied");
  });

  test("on the page Back led to while deleting", async () => {
    const file = makeFile("a.zip");
    const server = new FakeServer([file]);
    await openConsole(server, "/account");
    fireEvent.click(screen.getByRole("link", { name: "Files" }));
    await settle();
    const slow = server.hold("DELETE", `/api/files/${file.id}`);
    fireEvent.keyDown(document.body, { key: "a", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox"), {
      target: { value: "a.zip" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Delete file" }));
    await settle();
    await goBack();
    expect(window.location.pathname).toBe("/account");
    slow.release(problem(409, "Locked"));
    await settle();
    expect(said()).toBe("Locked.");
    expect(window.location.pathname).toBe("/account");
  });
});

test("a file opened up elsewhere is made private with the others", async () => {
  const [a, b] = [makeFile("a", { visibility: "private" }), makeFile("b")];
  const server = new FakeServer([a, b]);
  await openConsole(server);
  // On the phone, while this page still shows its lock.
  server.files = [
    { ...a, visibility: "public", updated_at: "2030-01-01T00:00:00.000Z" },
    b,
  ];
  await makeAllPrivate();
  expect(server.files.map((each) => each.visibility)).toEqual([
    "private",
    "private",
  ]);
});

test("a file that lost its tag elsewhere is tagged with the others", async () => {
  const [a, b] = [makeFile("a", { tags: ["trip"] }), makeFile("b")];
  const server = new FakeServer([a, b]);
  await openConsole(server);
  server.files = [
    { ...a, tags: [], updated_at: "2030-01-01T00:00:00.000Z" },
    b,
  ];
  fireEvent.keyDown(document.body, { key: "a", metaKey: true });
  const bar = within(screen.getByRole("toolbar"));
  fireEvent.click(bar.getByRole("button", { name: "Tags" }));
  await settle();
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "trip" }));
  await settle();
  expect(server.files.map((each) => each.tags)).toEqual([["trip"], ["trip"]]);
});

test("of many files, what is said about one is not said about the rest", async () => {
  const server = new FakeServer(many(3));
  await openConsole(server);
  server.files = server.files.slice(1);
  await makeAllPrivate();
  expect(said()).toBe(
    "1 of 3 files weren't changed. This file no longer exists or you don't have access.",
  );
});

describe("an upload that ended without an answer", () => {
  beforeEach(() => void vi.useFakeTimers());

  test("shows up once the connection is back", async () => {
    const server = new FakeServer([]);
    await openConsole(server);
    upload("a.txt");
    server.files = [makeFile("a.txt")];
    server.answer("GET", "/api/library", lost, 1);
    FakeUpload.open[0]!.lose();
    await settle();
    expect(shownFiles()).toEqual([]);
    await pass(5_000);
    expect(shownFiles()).toEqual(["a.txt"]);
  });

  test("shows up when it was stored after a proxy gave up", async () => {
    const server = new FakeServer([]);
    await openConsole(server);
    upload("a.txt");
    FakeUpload.open[0]!.answer(504, "<html>Gateway timeout");
    await pass(5_000);
    server.files = [makeFile("a.txt")];
    await pass(25_000);
    expect(shownFiles()).toEqual(["a.txt"]);
  });

  test("shows up when Cancel came too late", async () => {
    const server = new FakeServer([]);
    await openConsole(server);
    upload("a.txt");
    server.files = [makeFile("a.txt")];
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await settle();
    expect(shownFiles()).toEqual(["a.txt"]);
  });
});

test("back after a few seconds, one question brings the list and its count", async () => {
  vi.useFakeTimers();
  const server = new FakeServer([makeFile("a.zip")]);
  await openConsole(server, "/files?kind=other");
  await pass(3_000);
  server.files = [makeFile("new.zip"), ...server.files];
  const asked = server.requests.length;
  fireEvent.focus(window);
  fireEvent(document, new Event("visibilitychange"));
  await settle();
  expect(document.querySelector(".library-count")!.textContent).toBe("2 files");
  expect(shownFiles()).toHaveLength(2);
  expect(server.requests.slice(asked).map(({ url }) => url)).toEqual([
    "/api/library",
  ]);
});

test("a tag that is not allowed stays in the field with the reason", async () => {
  const file = makeFile("a.zip");
  const server = new FakeServer([file]);
  await openConsole(server, `/files?sel=${file.id}`);
  fireEvent.keyDown(document.body, { key: "i" });
  fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
  await settle();
  const field = screen.getByLabelText<HTMLInputElement>("Find or add a tag");
  fireEvent.change(field, { target: { value: "beach, 2026" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await settle();
  expect(server.sent("PATCH")).toHaveLength(0);
  expect(field.value).toBe("beach, 2026");
  expect(screen.getByText(/can't contain commas/u)).toBeTruthy();
});

describe("nothing stays stuck", () => {
  test("a menu goes for good when its file does", async () => {
    const files = ["a", "b"].map((name) => makeFile(name));
    const server = new FakeServer(files);
    await openConsole(server);
    const lookAgain = async () => {
      vi.setSystemTime(Date.now() + 10_000);
      fireEvent.focus(window);
      await settle();
    };
    fireEvent.contextMenu(fileLink("a"), { clientX: 40, clientY: 50 });
    expect(screen.getByRole("menu")).toBeTruthy();
    server.files = files.slice(1);
    await lookAgain();
    expect(screen.queryByRole("menu")).toBeNull();
    // An open menu holds the shortcuts back.
    fireEvent.keyDown(document.body, { key: "/" });
    expect(document.activeElement).toBe(
      screen.getByLabelText("Search names and tags"),
    );
    server.files = files;
    await lookAgain();
    expect(shownFiles()).toEqual(["a", "b"]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("the drop sheet goes with the files, whatever changed under them", async () => {
    vi.useFakeTimers();
    const photo = makeFile("new.png", { mime_type: "image/png" });
    const server = new FakeServer([photo]);
    await openConsole(server);
    await pass(5_100);
    const drag = (type: "dragEnter" | "dragLeave", at: Element) => {
      const event = createEvent[type](at);
      Object.defineProperty(event, "dataTransfer", {
        value: { types: ["Files"] },
      });
      fireEvent(at, event);
    };
    const picture = () =>
      fileLink("new.png").querySelector(".picture, .tile-file, .card-text")!;
    const before = picture();
    drag("dragEnter", before);
    expect(screen.getByText("Drop to upload")).toBeTruthy();
    server.files = [{ ...photo, stored_image: { width: 640, height: 400 } }];
    await pass(2_600);
    expect(before.isConnected).toBe(false);
    drag("dragEnter", picture());
    drag("dragLeave", before);
    expect(screen.getByText("Drop to upload")).toBeTruthy();
    drag("dragLeave", picture());
    expect(screen.queryByText("Drop to upload")).toBeNull();
  });

  test("the session error goes once the server says who this is", async () => {
    vi.useFakeTimers();
    const server = new FakeServer([makeFile("a.zip")]);
    server.answer("GET", "/api/auth/me", () => problem(500), 1);
    await openConsole(server, "/files", { me: null, responses: {} });
    expect(screen.getByRole("alert")).toBeTruthy();
    await pass(35_000);
    fireEvent.focus(window);
    await settle();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(shownFiles()).toEqual(["a.zip"]);
  });

  test("a list refused with the old session loads with the new one", async () => {
    vi.useFakeTimers();
    const server = new FakeServer(
      [makeFile("a.zip"), makeFile("b.zip", { tags: ["trip"] })],
      { pageSize: 1 },
    );
    const { leaveTo } = await openConsole(server);
    const slow = server.hold(
      "GET",
      (each) => each.path === "/api/files" && each.params.get("tag") === "trip",
    );
    fireEvent.click(screen.getByRole("link", { name: "Tags" }));
    await settle();
    fireEvent.click(screen.getByRole("link", { name: /^trip/u }));
    await settle();
    // The same person signs in again on another tab.
    act(() => publishSessionChange());
    await settle();
    slow.release(problem(401, "No session"));
    await settle();
    expect(shownFiles()).toEqual(["b.zip"]);
    expect(leaveTo).not.toHaveBeenCalled();
  });
});
