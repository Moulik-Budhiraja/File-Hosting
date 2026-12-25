import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { publishSessionChange } from "@/lib/session-signal";
import {
  clickFile,
  fileLink,
  goBack,
  openConsole,
  pageData,
  pass,
  prepareBrowser,
  settle,
  shownFiles,
} from "@/testing/console";
import {
  ada,
  FakeServer,
  json,
  kim,
  makeFile,
  problem,
  sam,
} from "@/testing/fake-server";

beforeEach(() => void prepareBrowser());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  for (const name of ["fs_tz", "fs_view"])
    document.cookie = `${name}=; Path=/; Max-Age=0`;
});

const follow = async (name: RegExp | string) => {
  fireEvent.click(screen.getByRole("link", { name }));
  await settle();
};
const title = () => screen.getByRole("heading", { level: 1 }).textContent;
const settingsLinks = () =>
  within(screen.getByRole("navigation", { name: "Settings" }))
    .getAllByRole("link")
    .map((link) => link.textContent);
/** The other pages ask for their own data, which is not what is tested here. */
function withSettings(server: FakeServer): FakeServer {
  server.answer("GET", "/api/api-keys", () => json(200, { api_keys: [] }));
  return server;
}

/** Another tab signs someone else in. */
async function signInElsewhere(
  server: FakeServer,
  viewer: FakeServer["viewer"],
) {
  server.viewer = viewer;
  act(() => publishSessionChange());
  await settle();
}

describe("moving between pages", () => {
  test("settings and back again, without asking the server for the files again", async () => {
    const server = withSettings(
      new FakeServer([makeFile("a.zip", { tags: ["bcu"] }), makeFile("b.zip")]),
    );
    await openConsole(server, "/files?tag=bcu");
    await follow(/settings/iu);
    expect(window.location.pathname).toBe("/account");
    await screen.findByRole("heading", { level: 1, name: "Account" });
    expect(shownFiles()).toEqual([]);
    expect(
      screen
        .getByRole("link", { name: "Account" })
        .getAttribute("aria-current"),
    ).toBe("page");
    // Back to the tag that was open, not to the start.
    await follow("Files");
    expect(window.location.search).toBe("?tag=bcu");
    expect(shownFiles()).toEqual(["a.zip"]);
    expect(server.sent("GET", "/api/files")).toEqual([]);
  });

  test("the list is where it was left", async () => {
    const scrolled = vi.fn();
    window.scrollTo = scrolled;
    await openConsole(withSettings(new FakeServer([makeFile("a.zip")])));
    window.scrollY = 640;
    fireEvent.scroll(window);
    await follow(/settings/iu);
    expect(scrolled).toHaveBeenLastCalledWith(0, 0);
    window.scrollY = 0;
    await goBack();
    expect(scrolled).toHaveBeenLastCalledWith(0, 640);
  });

  test("files and tags each keep their place, and a newly opened tag starts at its top", async () => {
    const scrolled = vi.fn();
    window.scrollTo = scrolled;
    await openConsole(
      new FakeServer([makeFile("a.zip", { tags: ["bcu"] }), makeFile("b.zip")]),
    );
    const at = (y: number) => {
      window.scrollY = y;
      fireEvent.scroll(window);
    };
    at(640);
    await follow("Tags");
    expect(scrolled).toHaveBeenLastCalledWith(0, 0);
    expect(document.title).toBe("Tags");
    at(300);
    await follow(/^bcu, 1 file$/u);
    expect(scrolled).toHaveBeenLastCalledWith(0, 0);
    expect(document.title).toBe("bcu");
    at(20);
    await goBack();
    expect(scrolled).toHaveBeenLastCalledWith(0, 300);
    await goBack();
    expect(scrolled).toHaveBeenLastCalledWith(0, 640);
    window.scrollY = 0;
  });

  test("starting in the settings, the files load once they are opened", async () => {
    const server = withSettings(new FakeServer([makeFile("a.zip")]));
    await openConsole(server, "/account");
    expect(server.requests).toEqual([]);
    await follow("Files");
    expect(window.location.pathname).toBe("/files");
    expect(shownFiles()).toEqual(["a.zip"]);
  });

  test("Back out of the files leaves nothing of them on top", async () => {
    const server = withSettings(new FakeServer([makeFile("a.zip")]));
    await openConsole(server, "/account");
    await follow("Files");
    fireEvent.contextMenu(fileLink("a.zip"), { clientX: 9, clientY: 9 });
    fireEvent.click(within(screen.getByRole("menu")).getByText("Delete"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    await goBack();
    expect(window.location.pathname).toBe("/account");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(title()).toBe("Account");
  });
});

describe("who sees what", () => {
  test("an admin is offered every page", async () => {
    await openConsole(withSettings(new FakeServer([])), "/account");
    expect(settingsLinks()).toEqual([
      "Account",
      "API keys",
      "People",
      "Storage",
    ]);
  });

  test("a member is never offered or shown the admin pages", async () => {
    const server = withSettings(new FakeServer([], { viewer: sam }));
    await openConsole(server, "/account");
    expect(settingsLinks()).toEqual(["Account", "API keys"]);
    for (const path of ["/users", "/system"]) {
      cleanup();
      server.requests.length = 0;
      await openConsole(server, path);
      expect(screen.getByRole("alert").textContent).toContain(
        "Admin account required.",
      );
      expect(server.requests).toEqual([]);
    }
    await follow("Go back");
    expect(window.location.pathname).toBe("/files");
    expect(title()).toBe("Files");
  });
});

describe("another person signs in elsewhere", () => {
  test("nothing of the first person stays, not even in the address", async () => {
    const server = new FakeServer(
      [
        makeFile("sams.zip", { owner_id: sam.id, visibility: "private" }),
        makeFile("kims.zip", { owner_id: kim.id, visibility: "private" }),
      ],
      { viewer: sam },
    );
    await openConsole(
      server,
      `/files?q=sams&visibility=private&sel=${server.files[0]!.id}&keep=1`,
    );
    expect(screen.getByRole("dialog", { name: "sams.zip" })).toBeTruthy();
    server.requests.length = 0;
    await signInElsewhere(server, kim);
    expect(window.location.search).toBe("?keep=1");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.textContent).not.toMatch(/sam/u);
    expect(shownFiles()).toEqual(["kims.zip"]);
    // Nothing was asked for with the first person's search.
    expect(server.requests.map((each) => each.url).join()).not.toMatch(
      /sams|visibility/u,
    );
  });

  test("a list asked for before the change never shows after it", async () => {
    const server = new FakeServer(
      [makeFile("sams.zip", { owner_id: sam.id })],
      { viewer: sam },
    );
    const slow = server.hold("GET", "/api/library");
    await openConsole(server, "/files", { responses: {} });
    expect(slow.asked()).toBe(true);
    await signInElsewhere(server, kim);
    slow.release();
    await settle();
    expect(shownFiles()).toEqual([]);
    expect(screen.getByRole("heading", { name: "No files" })).toBeTruthy();
  });

  test("a page made for someone else is not shown to the person signed in now", async () => {
    const server = new FakeServer(
      [makeFile("sams.zip", { owner_id: sam.id })],
      { viewer: sam },
    );
    const { responses } = await pageData(server, "/files");
    server.viewer = kim;
    await openConsole(server, "/files", {
      responses,
      me: null,
    });
    expect(server.sent("GET", "/api/auth/me")).toHaveLength(1);
    expect(shownFiles()).toEqual([]);
    expect(server.sent("GET", "/api/library")).toHaveLength(1);
  });

  test("an admin made a member loses the admin's files and pages at once", async () => {
    const server = new FakeServer([
      makeFile("others.zip", { owner_id: kim.id, visibility: "private" }),
      makeFile("own.zip"),
    ]);
    await openConsole(server);
    expect(shownFiles()).toHaveLength(2);
    await signInElsewhere(server, { ...ada, role: "member" });
    expect(shownFiles()).toEqual(["own.zip"]);
  });
});

describe("while someone else signs in on another tab", () => {
  /** Tells the page, whose question who it is now stays open. */
  async function signInSlowly(server: FakeServer, viewer: typeof sam | null) {
    const answer = server.hold("GET", "/api/auth/me");
    server.viewer = viewer;
    act(() => publishSessionChange());
    await settle();
    expect(answer.asked()).toBe(true);
    return answer;
  }

  /** Picks every file and confirms deleting them. */
  async function deleteAll(count: number) {
    fireEvent.keyDown(document.body, { key: "a", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox"), {
      target: { value: String(count) },
    });
    fireEvent.click(dialog.getByRole("button", { name: /^Delete/u }));
    await settle();
  }

  const eight = () =>
    Array.from({ length: 8 }, (_, index) => makeFile(`${index}.zip`));

  test.each([
    ["someone else", kim, 6],
    ["the same person again", ada, 8],
  ])(
    "deletes not sent yet wait, and go out only for the same person: %s",
    async (_, viewer, expected) => {
      const files = eight();
      const server = new FakeServer(files);
      await openConsole(server);
      const slow = files.map((file) =>
        server.hold("DELETE", `/api/files/${file.id}`),
      );
      await deleteAll(8);
      expect(server.sent("DELETE")).toHaveLength(6);
      const answer = await signInSlowly(server, { ...viewer, role: "admin" });
      for (const each of slow) each.release();
      await settle();
      expect(server.sent("DELETE")).toHaveLength(6);
      answer.release();
      await settle();
      await settle();
      expect(server.sent("DELETE")).toHaveLength(expected);
    },
  );

  test("a delete that finishes afterwards changes nothing for the next person", async () => {
    const file = makeFile("payslip.zip");
    const server = new FakeServer([file, makeFile("payslip2.zip")]);
    await openConsole(server, `/files?q=payslip&sel=${file.id}`);
    const slow = server.hold("DELETE", `/api/files/${file.id}`);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await settle();
    const dialog = within(screen.getByRole("dialog", { name: /Delete/u }));
    fireEvent.change(dialog.getByRole("textbox"), {
      target: { value: "payslip.zip" },
    });
    fireEvent.click(dialog.getByRole("button", { name: /^Delete/u }));
    await settle();
    expect(slow.asked()).toBe(true);
    await signInElsewhere(server, sam);
    expect(window.location.search).toBe("");
    const asked = server.requests.length;
    slow.release();
    await settle();
    expect(window.location.search).toBe("");
    expect(server.requests).toHaveLength(asked);
  });

  test("a late answer about the last session doesn't end the new one", async () => {
    const file = makeFile("a.zip");
    const server = new FakeServer([
      file,
      makeFile("b.zip", { owner_id: sam.id }),
    ]);
    const { leaveTo } = await openConsole(server, `/files?sel=${file.id}`);
    const slow = server.hold("PATCH", `/api/files/${file.id}`);
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    fireEvent.click(screen.getByRole("radio", { name: "Only you" }));
    await settle();
    expect(slow.asked()).toBe(true);
    await signInElsewhere(server, sam);
    slow.release(problem(401));
    await settle();
    expect(leaveTo).not.toHaveBeenCalled();
    expect(shownFiles()).toEqual(["b.zip"]);
  });

  test("while nobody can say who it is, nothing is changed", async () => {
    const file = makeFile("a.zip");
    const server = new FakeServer([file]);
    await openConsole(server);
    server.answer("GET", "/api/auth/me", () => problem(500));
    server.viewer = { ...kim, role: "admin" };
    act(() => publishSessionChange());
    await settle();
    fireEvent.keyDown(document.body, { key: "a", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox"), {
      target: { value: "a.zip" },
    });
    fireEvent.click(dialog.getByRole("button", { name: /^Delete/u }));
    await settle();
    expect(server.sent("DELETE")).toEqual([]);
    expect(shownFiles({ behind: true })).toEqual(["a.zip"]);
  });
});

describe("the session", () => {
  test("a page for no one goes straight to sign-in without asking", async () => {
    const server = new FakeServer([], { viewer: null });
    const { leaveTo } = await openConsole(server, "/files?tag=bcu");
    expect(leaveTo).toHaveBeenCalledExactlyOnceWith(
      "/login?next=%2Ffiles%3Ftag%3Dbcu",
    );
    expect(server.requests).toEqual([]);
    expect(document.body.textContent).toBe("");
  });

  test("signing out ends here, and only once the server agrees", async () => {
    const server = withSettings(new FakeServer([]));
    server.answer("POST", "/api/auth/logout", () => problem(500), 1);
    const { leaveTo } = await openConsole(server, "/account");
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await settle();
    expect(leaveTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await settle();
    expect(leaveTo).toHaveBeenCalledExactlyOnceWith("/login?next=%2Faccount");
  });

  test("signing out leaves nothing in the address of what was looked for", async () => {
    const server = withSettings(new FakeServer([makeFile("a.zip")]));
    const { leaveTo } = await openConsole(server, "/files?q=payslip&sel=x");
    server.viewer = null;
    window.localStorage.removeItem("fs.session-active");
    act(() => publishSessionChange());
    await settle();
    expect(leaveTo).toHaveBeenCalledExactlyOnceWith("/login?next=%2Ffiles");
  });

  test("a refused request says signed out when that happened on another tab", async () => {
    const server = withSettings(new FakeServer([makeFile("a.zip")]));
    const { leaveTo } = await openConsole(server, "/files?q=payslip");
    server.viewer = null;
    window.localStorage.removeItem("fs.session-active");
    vi.setSystemTime(Date.now() + 10_000);
    fireEvent.focus(window);
    await settle();
    expect(server.sent("GET", "/api/auth/me")).toEqual([]);
    expect(leaveTo).toHaveBeenCalledExactlyOnceWith("/login?next=%2Ffiles");
  });

  test("a session that ran out returns to the same place", async () => {
    const server = withSettings(new FakeServer([makeFile("a.zip")]));
    const { leaveTo } = await openConsole(server, "/files?q=report#part");
    server.viewer = null;
    act(() => publishSessionChange());
    await settle();
    expect(leaveTo).toHaveBeenCalledExactlyOnceWith(
      "/login?next=%2Ffiles%3Fq%3Dreport%23part&expired=1",
    );
  });

  test("when the server can't say who this is, it is asked, and a failure can be retried", async () => {
    const server = new FakeServer([makeFile("a.zip")]);
    server.answer("GET", "/api/auth/me", () => problem(500), 1);
    await openConsole(server, "/files", { me: null, responses: {} });
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't load your session. Nothing was changed.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(shownFiles()).toEqual(["a.zip"]);
  });
});

test("a file dropped on a settings page doesn't replace the page", async () => {
  await openConsole(withSettings(new FakeServer([])), "/account");
  for (const type of ["dragover", "drop"]) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const dataTransfer = { types: ["Files"], dropEffect: "copy" };
    Object.assign(event, { dataTransfer });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe("none");
  }
});

describe("dates", () => {
  const at = (now: string) =>
    vi.useFakeTimers({ now: Date.parse(now), toFake: ["Date"] });
  const zone = (timeZone: string) =>
    vi
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);

  test("move to the reader's time zone, which the next page starts with", async () => {
    at("2026-12-24T12:00:00.000Z");
    zone("America/New_York");
    const file = makeFile("late.zip", {
      created_at: "2026-12-24T04:30:00.000Z",
    });
    await openConsole(new FakeServer([file]));
    expect(
      screen.getByRole("region", { name: "Untagged, Yesterday" }),
    ).toBeTruthy();
    expect(document.cookie).toContain(
      `fs_tz=${encodeURIComponent("America/New_York")}`,
    );
  });

  test("a page left open overnight says yesterday the next morning", async () => {
    at("2026-12-31T20:00:00.000Z");
    zone("UTC");
    const file = makeFile("a.zip", { created_at: "2026-12-31T19:00:00.000Z" });
    await openConsole(new FakeServer([file]));
    expect(
      screen.getByRole("region", { name: "Untagged, Today" }),
    ).toBeTruthy();
    at("2027-01-01T20:00:00.000Z");
    fireEvent.focus(window);
    await settle();
    expect(
      screen.getByRole("region", { name: "Untagged, Yesterday" }),
    ).toBeTruthy();
    clickFile("a.zip");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText(/^Dec 31, 2026, /u)).toBeTruthy();
  });
});

test("an open tab checks who is signed in without keeping the session alive", async () => {
  vi.useFakeTimers();
  const server = new FakeServer([makeFile("a.zip")]);
  const { leaveTo } = await openConsole(server);
  await pass(61_000);
  expect(server.sent("GET", "/api/auth/me").map((each) => each.url)).toEqual([
    "/api/auth/me?probe=1",
  ]);
  server.viewer = null;
  await pass(60_000);
  expect(leaveTo.mock.calls[0]![0]).toContain("expired=1");
});
