import {
  cleanup,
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
  goBack,
  goForward,
  openConsole,
  pass,
  prepareBrowser,
  settle,
  shownFiles,
} from "@/testing/console";
import {
  ada,
  FakeServer,
  kim,
  makeFile,
  problem,
  sam,
} from "@/testing/fake-server";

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

const viewer = () => screen.queryByRole("dialog", { name: /./u });
/** The panel beside the file, which is closed until it is asked for. */
const panel = () => {
  const name = "File details";
  if (!screen.queryByRole("region", { name }))
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
  return screen.getByRole("region", { name });
};
const details = () => within(panel());
/** What the panel says about the file, by label. */
const facts = () => {
  const terms = [...panel().querySelectorAll("dt")];
  return Object.fromEntries(
    terms.map((term) => [
      term.textContent,
      term.nextElementSibling!.textContent!.trim(),
    ]),
  );
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const key = async (key: string, init: KeyboardEventInit = {}) => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
  await settle();
};
const more = async (name: string) => {
  await press("More");
  fireEvent.click(within(screen.getByRole("menu")).getByText(name));
  await settle();
};
const openFile = (server: FakeServer, file: FileMetadata | string) =>
  openConsole(
    server,
    `/files?sel=${typeof file === "string" ? file : file.id}`,
  );

const three = () => ["a.zip", "b.zip", "c.zip"].map((name) => makeFile(name));

test("a file opened by its link closes when it is deleted elsewhere", async () => {
  // Too old to be in the list that came with the page.
  const old = makeFile("old.zip", { created_at: "2020-01-01T00:00:00Z" });
  const server = new FakeServer([makeFile("a.zip"), makeFile("b.zip"), old], {
    pageSize: 1,
  });
  await openConsole(server, `/files?sel=${old.id}`);
  expect(screen.getByRole("dialog", { name: "old.zip" })).toBeTruthy();
  server.files = server.files.map((file) =>
    file.id === old.id
      ? { ...file, tags: ["found"], updated_at: "2030-01-01" }
      : file,
  );
  fireEvent.focus(window);
  await settle();
  expect(
    details().getByRole("button", { name: "Remove tag found" }),
  ).toBeTruthy();

  server.files = server.files.filter((file) => file.id !== old.id);
  fireEvent.focus(window);
  await settle();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(window.location.search).toBe("");
});

describe("opening and moving", () => {
  test("the open file is in the address, and Back closes it", async () => {
    const server = new FakeServer(three());
    await openConsole(server);
    clickFile("b.zip");
    await settle();
    expect(viewer()?.getAttribute("aria-label")).toBe("b.zip");
    expect(window.location.search).toBe(`?sel=${server.files[1]!.id}`);
    await goBack();
    expect(viewer()).toBeNull();
    expect(window.location.search).toBe("");
  });

  test("arrows and buttons move along, and stop at the ends", async () => {
    await openConsole(new FakeServer(three()));
    clickFile("a.zip");
    await settle();
    const steps = window.history.length;
    expect(screen.queryByRole("button", { name: "Previous file" })).toBeNull();
    await key("ArrowRight");
    expect(screen.getByRole("dialog", { name: "b.zip" })).toBeTruthy();
    await press("Next file");
    expect(screen.getByRole("dialog", { name: "c.zip" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Next file" })).toBeNull();
    await key("ArrowRight");
    await key("ArrowLeft");
    expect(screen.getByRole("dialog", { name: "b.zip" })).toBeTruthy();
    // Looking through files is one step, so Back leaves them all at once.
    expect(window.history.length).toBe(steps);
    await goBack();
    expect(viewer()).toBeNull();
  });

  test("closing is the same step as Back, so Back does not open it again", async () => {
    await openConsole(new FakeServer(three()));
    for (const name of ["a.zip", "b.zip"]) {
      clickFile(name);
      await settle();
      await key("ArrowRight");
      const steps = window.history.length;
      await key("Escape");
      await waitFor(() => expect(viewer()).toBeNull());
      expect(window.location.search).toBe("");
      expect(window.history.length).toBe(steps);
    }
    // One place to return to, however many files were opened.
    await goForward();
    expect(viewer()).not.toBeNull();
    await key("Escape");
    await waitFor(() => expect(viewer()).toBeNull());
  });

  test("a file opened by its address closes to the list", async () => {
    const files = three();
    await openConsole(new FakeServer(files), `/files?sel=${files[1]!.id}`);
    expect(viewer()).not.toBeNull();
    await key("Escape");
    expect(viewer()).toBeNull();
    expect(window.location.pathname).toBe("/files");
    expect(window.location.search).toBe("");
  });

  test("closing puts focus on the file last looked at", async () => {
    await openConsole(new FakeServer(three()));
    clickFile("a.zip");
    await settle();
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(
      true,
    );
    await key("ArrowRight");
    await key("Escape");
    expect(viewer()).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(fileLink("b.zip")));
    expect(window.location.search).toBe("");
  });

  test("the page behind an open file is out of reach until it closes", async () => {
    await openConsole(new FakeServer(three()));
    const behind = () => [
      screen.getByRole("searchbox", { name: "Search names and tags" }),
      screen.getByRole("navigation", { name: "Main" }),
      fileLink("a.zip"),
    ];
    clickFile("a.zip");
    await settle();
    for (const element of behind())
      expect(element.closest("[inert]")).not.toBeNull();
    expect(screen.getByRole("dialog").closest("[inert]")).toBeNull();
    await key("Escape");
    for (const element of behind())
      expect(element.closest("[inert]")).toBeNull();
  });

  test("moving past the last file loaded brings in the next page", async () => {
    const server = new FakeServer(three());
    server.pageSize = 2;
    await openConsole(server);
    clickFile("b.zip");
    await settle();
    await press("Next file");
    expect(screen.getByRole("dialog", { name: "c.zip" })).toBeTruthy();
  });

  test("a file outside the loaded list opens from its link alone", async () => {
    const server = new FakeServer(three());
    server.pageSize = 1;
    await openFile(server, server.files[2]!);
    expect(screen.getByRole("dialog", { name: "c.zip" })).toBeTruthy();
    expect(server.sent("GET", `/api/files/${server.files[2]!.id}`)).toEqual([]);
  });

  test("a link to a file that is gone shows the library, without a loop", async () => {
    const server = new FakeServer(three());
    await openFile(server, "defunct");
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(viewer()).toBeNull();
    expect(shownFiles()).toHaveLength(3);
    expect(server.sent("GET", "/api/files/defunct")).toHaveLength(1);
  });

  test("a link that can't be reached keeps its place and tries again", async () => {
    const server = new FakeServer(three());
    server.answer("GET", "/api/files/later", () => problem(502), 1);
    vi.useFakeTimers();
    await openFile(server, "later");
    await settle();
    expect(screen.getByText(/^Couldn't open the file/u)).toBeTruthy();
    expect(window.location.search).toBe("?sel=later");
    server.files = [...server.files, makeFile("later.zip", { id: "later" })];
    await pass(3_100);
    expect(viewer()?.getAttribute("aria-label")).toBe("later.zip");
  });

  test("a swipe moves on, a scroll does not", async () => {
    const server = new FakeServer(three());
    await openFile(server, server.files[1]!);
    const stage = screen.getByText("No preview for this file");
    const swipe = async (x: number, y: number) => {
      fireEvent.touchStart(stage, {
        touches: [{ clientX: 200, clientY: 200 }],
      });
      fireEvent.touchEnd(stage, {
        changedTouches: [{ clientX: 200 + x, clientY: 200 + y }],
      });
      await settle();
    };
    await swipe(-20, 0);
    await swipe(-90, 80);
    expect(screen.getByRole("dialog", { name: "b.zip" })).toBeTruthy();
    await swipe(-90, 10);
    expect(screen.getByRole("dialog", { name: "c.zip" })).toBeTruthy();
    await swipe(90, 0);
    expect(screen.getByRole("dialog", { name: "b.zip" })).toBeTruthy();
  });
});

describe("what it says about a file", () => {
  test("size, pixels, time and who uploaded it", async () => {
    const file = makeFile("photo.png", {
      mime_type: "image/png",
      size: 48 * 1024,
      owner_id: sam.id,
      created_at: new Date(2025, 2, 1, 15, 4).toISOString(),
      dimensions: { width: 3024, height: 1964 },
    });
    await openFile(new FakeServer([file]), file);
    expect(facts()).toMatchObject({
      Size: "48 KB",
      Dimensions: "3024 × 1964",
      Uploaded: "Mar 1, 2025, 3:04 PM",
      By: "sam",
    });
  });

  test("a file nobody owns has no owner line", async () => {
    const file = makeFile("a.zip", { owner_id: null });
    await openFile(new FakeServer([file]), file);
    expect(facts()).not.toHaveProperty("By");
  });

  test("a member sees that it is someone else's, never an id, and can't change it", async () => {
    const file = makeFile("a.zip", {
      owner_id: "bd87d8d8-1111-2222-3333-444455556666",
      tags: ["trip"],
    });
    const server = new FakeServer([file], { viewer: sam });
    await openConsole(server, `/files?scope=all&sel=${file.id}`);
    expect(facts().By).toBe("another user");
    expect(document.body.textContent).not.toContain("bd87d8d8");
    expect(details().getByText("Anyone with the link")).toBeTruthy();
    expect(details().getByText("trip")).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: /tag/iu })).toBeNull();
    await press("More");
    expect(screen.getByRole("menu").textContent).not.toMatch(
      /Delete|Owner|Access|Tags/u,
    );
  });
});

describe("what it shows", () => {
  const stored = { stored_image: { width: 1920, height: 1080 } };

  test("a picture zooms to the original and back", async () => {
    const file = makeFile("photo.png", { mime_type: "image/png", ...stored });
    const server = new FakeServer([file]);
    await openFile(server, file);
    const sources = () =>
      [...screen.getByRole("dialog").querySelectorAll("img")].map((image) =>
        image.getAttribute("src"),
      );
    expect(screen.getByRole("img", { name: "photo.png" })).toBeTruthy();
    expect(sources()).toEqual([
      `/raw/${file.id}/thumbnail`,
      `/raw/${file.id}/standard`,
    ]);
    await press("Zoom in");
    expect(sources()).toContain(`/raw/${file.id}`);
    // Escape first leaves the zoom, then the file.
    await key("Escape");
    expect(screen.getByRole("button", { name: "Zoom in" })).toBeTruthy();
    await key("Escape");
    expect(viewer()).toBeNull();
  });

  test("text is read from the file and shown as text", async () => {
    const file = makeFile("page.html", {
      mime_type: "text/html",
      size: 300 * 1024,
    });
    const server = new FakeServer([file]);
    server.answer(
      "GET",
      `/raw/${file.id}`,
      () => new Response("<script>alert(1)</script>"),
    );
    await openFile(server, file);
    expect(screen.getByText("<script>alert(1)</script>")).toBeTruthy();
    expect(screen.getByText("Showing the first 256 KB")).toBeTruthy();
    expect(
      screen.getByRole("dialog").querySelector("script, iframe"),
    ).toBeNull();
  });

  test("text already shown is not read again when the list refreshes", async () => {
    vi.useFakeTimers();
    const file = makeFile("notes.txt", { mime_type: "text/plain" });
    const server = new FakeServer([file]);
    server.answer("GET", `/raw/${file.id}`, () => new Response("hello"));
    await openFile(server, file);
    await pass(6_000);
    fireEvent.focus(window);
    await settle();
    expect(server.sent("GET", "/api/library")).toHaveLength(2);
    expect(screen.getByText("hello")).toBeTruthy();
    expect(server.sent("GET", `/raw/${file.id}`)).toHaveLength(1);
  });

  test("a picture whose stored copy is lost falls back to the original, then says so", async () => {
    const file = makeFile("photo.png", { mime_type: "image/png", ...stored });
    await openFile(new FakeServer([file]), file);
    const picture = () => screen.getByRole("img", { name: "photo.png" });
    fireEvent.error(picture());
    expect(picture().getAttribute("src")).toBe(`/raw/${file.id}`);
    fireEvent.error(picture());
    expect(screen.queryByRole("img", { name: "photo.png" })).toBeNull();
    expect(screen.getByText(/^Couldn.t load this file$/u)).toBeTruthy();
    // It can still be downloaded, shared and deleted.
    expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
  });

  test("a file only called text is not shown as a page of symbols", async () => {
    const file = makeFile("a.ts", { mime_type: "text/plain" });
    const server = new FakeServer([file]);
    server.answer("GET", `/raw/${file.id}`, () => new Response("G\0\0\u0001"));
    await openFile(server, file);
    expect(screen.getByText("No preview for this file")).toBeTruthy();
  });

  test("text that can't be read says so", async () => {
    const file = makeFile("notes.txt", { mime_type: "text/plain" });
    const server = new FakeServer([file]);
    server.answer("GET", `/raw/${file.id}`, () => problem(500));
    await openFile(server, file);
    expect(screen.getByText(/^Couldn.t load this file$/u)).toBeTruthy();
  });

  test("video and sound play in place, and arrow keys then move in them", async () => {
    const [video, sound] = [
      makeFile("clip.mp4", { mime_type: "video/mp4", ...stored }),
      makeFile("memo.m4a", { mime_type: "audio/mp4" }),
    ];
    await openFile(new FakeServer([video, sound]), video);
    const player = document.querySelector("video")!;
    expect(player.getAttribute("src")).toBe(`/raw/${video.id}`);
    expect(player.controls).toBe(true);
    Object.defineProperties(player, {
      videoWidth: { value: 1280 },
      videoHeight: { value: 720 },
      duration: { value: 125.4 },
    });
    fireEvent.loadedMetadata(player);
    expect(facts()).toMatchObject({ Dimensions: "1280 × 720", Length: "2:05" });
    fireEvent.keyDown(player, { key: "ArrowRight" });
    expect(screen.getByRole("dialog", { name: "clip.mp4" })).toBeTruthy();
    await press("Next file");
    expect(document.querySelector("audio")?.getAttribute("src")).toBe(
      `/raw/${sound.id}`,
    );
    expect(facts()).not.toHaveProperty("Dimensions");
    expect(facts().Length).toBe("");
  });
});

describe("changing a file", () => {
  const chosen = () => screen.getByRole("radio", { checked: true }).textContent;

  test("access is shown at once, sent, and put back when refused", async () => {
    const file = makeFile("a.zip");
    const server = new FakeServer([file]);
    await openFile(server, file);
    panel();
    expect(chosen()).toBe("Anyone");
    const slow = server.hold("PATCH", `/api/files/${file.id}`);
    fireEvent.click(screen.getByRole("radio", { name: "Signed in" }));
    expect(chosen()).toBe("Signed in");
    slow.release();
    await settle();
    expect(server.files[0]!.visibility).toBe("protected");

    server.answer("PATCH", `/api/files/${file.id}`, () =>
      problem(400, "Not while it is shared"),
    );
    fireEvent.click(screen.getByRole("radio", { name: "Only you" }));
    expect(chosen()).toBe("Only you");
    await settle();
    expect(chosen()).toBe("Signed in");
    expect(screen.getByText("Not while it is shared.")).toBeTruthy();
  });

  test("arrow keys among the choices choose nothing and stay on the file", async () => {
    const files = three();
    const server = new FakeServer(files);
    await openFile(server, files[1]!);
    panel();
    screen.getByRole("radio", { name: "Anyone" }).focus();
    await key("ArrowRight");
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Signed in" }),
    );
    expect(chosen()).toBe("Anyone");
    expect(server.sent("PATCH")).toEqual([]);
    expect(screen.getByRole("dialog", { name: "b.zip" })).toBeTruthy();
  });

  test("tags come off with a click and go on from the picker", async () => {
    const file = makeFile("a.zip", { tags: ["old", "trip"] });
    const server = new FakeServer([file]);
    await openFile(server, file);
    panel();
    await press("Remove tag old");
    expect(details().queryByText("old")).toBeNull();
    await press("Add tag");
    const field = screen.getByLabelText("Find or add a tag");
    fireEvent.change(field, { target: { value: "new" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
    expect(server.files[0]!.tags).toEqual(["new", "trip"]);
    expect(details().getByText("new")).toBeTruthy();
    // The picker has the keyboard. Escape closes it and not the file.
    await key("Escape");
    expect(screen.queryByLabelText("Find or add a tag")).toBeNull();
    expect(screen.getByRole("dialog", { name: "a.zip" })).toBeTruthy();
  });

  test("taking off the tag of the list leaves the way to the next file", async () => {
    const tagged = ["a.txt", "b.txt", "c.txt"].map((name) =>
      makeFile(name, { tags: ["bcu"], mime_type: "text/plain" }),
    );
    await openConsole(new FakeServer(tagged), "/files?tag=bcu");
    clickFile("b.txt");
    await settle();
    await key("i");
    fireEvent.click(screen.getByRole("button", { name: "Remove tag bcu" }));
    await settle();
    expect(shownFiles({ behind: true })).toEqual(["a.txt", "c.txt"]);
    expect(screen.getByRole("dialog", { name: "b.txt" })).toBeTruthy();
    await key("ArrowRight");
    expect(screen.getByRole("dialog", { name: "c.txt" })).toBeTruthy();
    await key("ArrowLeft");
    expect(screen.getByRole("dialog", { name: "a.txt" })).toBeTruthy();
  });

  test("what is open on top of a file goes away with it", async () => {
    const server = new FakeServer([makeFile("a.txt"), makeFile("b.txt")]);
    await openConsole(server);
    clickFile("a.txt");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("menu")).toBeTruthy();
    await goBack();
    expect(screen.queryByRole("menu")).toBeNull();
    clickFile("a.txt");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(screen.getByRole("dialog", { name: /^Delete/u })).toBeTruthy();
    await goBack();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("an admin can hand a file to another active person", async () => {
    const file = makeFile("a.zip");
    const server = new FakeServer([file]);
    server.users = [ada, sam, { ...kim, active: false }];
    await openFile(server, file);
    await more("Owner");
    const people = within(screen.getByRole("menu")).getAllByRole(
      "menuitemradio",
    );
    expect(people.map((person) => person.textContent)).toEqual(["ada", "sam"]);
    fireEvent.click(people[1]!);
    await settle();
    expect(server.sent("PATCH")[0]!.body).toEqual({ owner_id: sam.id });
    expect(facts().By).toBe("sam");
  });

  test("links, the file and its fingerprint can be taken from here", async () => {
    const file = makeFile("a.zip");
    await openFile(new FakeServer([file]), file);
    await press("Copy link");
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    await more("Copy direct link");
    await more("Copy SHA-256");
    await key("c", { metaKey: true });
    expect(copied).toEqual([
      file.preview_url,
      file.raw_url,
      file.sha256,
      file.preview_url,
    ]);
    fireEvent.click(screen.getByRole("link", { name: "Download" }));
    expect(downloads).toEqual([{ href: `/raw/${file.id}`, name: "a.zip" }]);
  });

  test("after deleting, the next file opens and Back does not return to it", async () => {
    const server = new FakeServer(three());
    await openConsole(server);
    clickFile("b.zip");
    await settle();
    await more("Delete");
    fireEvent.change(screen.getByLabelText("Type b.zip to confirm"), {
      target: { value: "b.zip" },
    });
    await press("Delete file");
    expect(screen.getByRole("dialog", { name: "c.zip" })).toBeTruthy();
    expect(window.location.search).toBe(`?sel=${server.files[1]!.id}`);
    await goBack();
    expect(viewer()).toBeNull();
    expect(shownFiles()).toEqual(["a.zip", "c.zip"]);
  });

  test("a file deleted elsewhere closes, says why, and leaves the list", async () => {
    const files = three();
    const server = new FakeServer(files);
    await openFile(server, files[0]!);
    server.files = files.slice(1);
    panel();
    fireEvent.click(screen.getByRole("radio", { name: "Only you" }));
    await settle();
    await settle();
    expect(viewer()).toBeNull();
    expect(screen.getByText(/no longer exists/u)).toBeTruthy();
    expect(shownFiles()).toEqual(["b.zip", "c.zip"]);
    expect(window.location.search).toBe("");
  });
});
