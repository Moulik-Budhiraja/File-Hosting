import { afterEach, describe, expect, test, vi } from "vitest";

import { ada, FakeServer, makeFile, problem, sam } from "@/testing/fake-server";
import {
  filesApiPath,
  parseLibraryQuery,
  type LibraryQuery,
} from "@/lib/library-query";
import { ResponseCache } from "@/lib/response-cache";
import type { FileMetadata } from "@/lib/types";
import { LIBRARY_PATH } from "./library-index";
import { LibraryStore } from "./library-store";

const everything = parseLibraryQuery(new URLSearchParams(), "admin");
const query = (change: Partial<LibraryQuery>) => ({ ...everything, ...change });

let server: FakeServer;
let store: LibraryStore;

function start(
  files: FileMetadata[],
  { viewer = ada, seeded = {} as Record<string, unknown> } = {},
) {
  server = new FakeServer(files, { viewer });
  vi.stubGlobal("fetch", server.fetch);
  store = new LibraryStore(
    new ResponseCache(seeded, Date.now()),
    viewer,
    "https://files.test",
  );
}

const names = (change: Partial<LibraryQuery> = {}) =>
  store.view(query(change)).items.map((file) => file.name);
const load = (maximumAgeMs?: number) =>
  store.load(everything, { maximumAgeMs });
const asked = () => server.sent("GET", LIBRARY_PATH).length;
const later = (file: FileMetadata, change: Partial<FileMetadata>) => ({
  ...file,
  updated_at: "2030-01-01T00:00:00.000Z",
  ...change,
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a library that is sent whole", () => {
  const files = () => [
    makeFile("report.pdf", {
      tags: ["web", "docs"],
      mime_type: "application/pdf",
      visibility: "private",
      owner_id: null,
    }),
    makeFile("clip.mp4", {
      tags: ["web"],
      mime_type: "video/mp4",
      stored_image: { width: 1280, height: 720, version: "v1" },
      color: "#0a0b0c",
      duration: 12.5,
    }),
    makeFile("site", { archive: "tar.gz", owner_id: sam.id }),
  ];

  test("every record comes out as the server has it", async () => {
    start(files());
    await load();
    expect(store.view(everything).items).toEqual(
      server.files.map((file) => ({
        ...file,
        // Known once the file itself is asked for.
        sha256: "",
        dimensions: undefined,
        color: file.color ?? null,
        duration: file.duration ?? null,
      })),
    );
  });

  test("tags, filters, searches and counts ask nothing more", async () => {
    start(files());
    await load();
    server.requests.length = 0;
    expect(names({ tag: "web" })).toEqual(["report.pdf", "clip.mp4"]);
    expect(names({ kind: "video" })).toEqual(["clip.mp4"]);
    expect(names({ q: "docs" })).toEqual(["report.pdf"]);
    expect(names({ untagged: true })).toEqual(["site"]);
    expect(names({ archive: "tar.gz" })).toEqual(["site"]);
    expect(names({ mine: true })).toEqual(["clip.mp4"]);
    expect(store.view(query({ q: "nothing" }))).toMatchObject({
      items: [],
      settled: true,
      more: false,
    });
    for (const change of [{ tag: "web" }, { q: "docs" }])
      await store.load(query(change));
    await store.loadSummary(false);
    expect(server.requests).toEqual([]);
    expect(store.summary(false)).toMatchObject({
      count: 3,
      bytes: 3 * 1024,
      untagged: { count: 1 },
      tags: [
        { name: "web", count: 2 },
        { name: "docs", count: 1 },
      ],
    });
    expect(store.summary(true)).toMatchObject({ count: 1, untagged: null });
  });

  test("the answer that came with the page is used without asking", async () => {
    const other = new FakeServer(files());
    start([], {
      seeded: {
        [LIBRARY_PATH]: await other.respond(LIBRARY_PATH),
      },
    });
    expect(names()).toEqual(["report.pdf", "clip.mp4", "site"]);
    await load();
    expect(asked()).toBe(0);
  });

  test("the first page shows until the rest is here", async () => {
    const all = files();
    start(all, {
      seeded: {
        [filesApiPath(everything)]: {
          items: all.slice(0, 1),
          next_cursor: "c1",
        },
      },
    });
    expect(names()).toEqual(["report.pdf"]);
    const slow = server.hold("GET", LIBRARY_PATH);
    const loading = load();
    expect(names()).toEqual(["report.pdf"]);
    slow.release();
    await loading;
    expect(names()).toHaveLength(3);
  });

  test("a refresh keeps the records nothing happened to", async () => {
    start(files());
    await load();
    const before = store.view(everything).items;
    const [report, clip] = server.files;
    server.files = [
      report!,
      later(clip!, { name: "renamed.mp4" }),
      server.files[2]!,
    ];
    await load(0);
    const after = store.view(everything).items;
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect(after[1]!.name).toBe("renamed.mp4");
    expect(after[2]).toBe(before[2]);
  });

  test("a view is the same one until a file changes", async () => {
    start(files());
    await load();
    const view = store.view(query({ tag: "web" }));
    expect(store.view(query({ tag: "web" }))).toBe(view);
    expect(store.summary(false)).toBe(store.summary(false));
    store.put(later(server.files[2]!, { tags: ["web"] }));
    expect(names({ tag: "web" })).toEqual(["report.pdf", "clip.mp4", "site"]);
  });
});

describe("changes made while the library is on its way", () => {
  test("an edit, an upload and a delete all stay", async () => {
    const [a, b, c] = ["a", "b", "c"].map((name) => makeFile(name));
    start([a!, b!, c!]);
    await load();
    const slow = server.hold("GET", LIBRARY_PATH);
    const loading = load(0);
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    store.put(later(a!, { tags: ["new"] }));
    store.put(makeFile("d", { created_at: "2030-01-01T00:00:00.000Z" }));
    store.remove(b!.id);
    slow.release();
    await loading;
    expect(names()).toEqual(["d", "a", "c"]);
    expect(names({ tag: "new" })).toEqual(["a"]);
    expect(store.find(b!.id)).toBeNull();
  });

  test("a change being saved shows over an older answer, and goes if refused", async () => {
    const file = makeFile("a", { tags: ["old"] });
    start([file]);
    await load();
    let refuse!: () => void;
    const saving = store
      .change(
        file,
        (each) => ({ ...each, tags: ["new"] }),
        () =>
          new Promise((_, reject) => {
            refuse = () => reject(new Error("refused"));
          }),
      )
      .catch(() => undefined);
    await load(0);
    expect(names({ tag: "new" })).toEqual(["a"]);
    refuse();
    await saving;
    expect(names({ tag: "old" })).toEqual(["a"]);
  });

  test("one that must be fresh is asked for once more after an older one", async () => {
    start([]);
    await load();
    const slow = server.hold("GET", LIBRARY_PATH);
    void load(0);
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    const before = asked();
    void load(0);
    void load(0);
    server.files = [makeFile("a")];
    slow.release();
    await vi.waitFor(() => expect(names()).toEqual(["a"]));
    expect(asked()).toBe(before + 1);
  });
});

describe("when it can't be had whole", () => {
  test("too many files are loaded list by list, and it isn't asked for again", async () => {
    start([makeFile("a.zip"), makeFile("b.zip"), makeFile("c.zip")]);
    server.pageSize = 2;
    await load();
    expect(names()).toEqual(["a.zip", "b.zip"]);
    expect(store.view(everything).more).toBe(true);
    await store.load(query({ kind: "other" }));
    expect(asked()).toBe(1);
  });

  test("a library that outgrows it goes on list by list", async () => {
    start([makeFile("a.zip"), makeFile("b.zip")]);
    await load();
    server.pageSize = 1;
    await load(0);
    // Every page that was on screen is asked for, so nothing goes missing.
    expect(names()).toEqual(["a.zip", "b.zip"]);
    expect(server.sent("GET", "/api/files")).toHaveLength(2);
  });

  test("a failure falls back to the list, and the next look tries again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    start([makeFile("a.zip")]);
    server.answer("GET", LIBRARY_PATH, () => problem(500), 1);
    await load();
    expect(names()).toEqual(["a.zip"]);
    expect(server.sent("GET", "/api/files")).toHaveLength(1);
    vi.advanceTimersByTime(6_000);
    await load();
    expect(asked()).toBe(2);
    server.requests.length = 0;
    await store.load(query({ q: "a" }));
    expect(server.requests).toEqual([]);
  });

  test("a changed file that was then deleted elsewhere is gone for good", async () => {
    start([makeFile("a.zip"), makeFile("b.zip")]);
    await load();
    const [kept, gone] = server.files as [FileMetadata, FileMetadata];
    for (const file of [kept, gone])
      store.put(later(file, { visibility: "private" }));
    server.files = [server.files[0]!];
    // One uploaded after the question was asked can't be in the answer.
    const slow = server.hold("GET", LIBRARY_PATH);
    const refresh = load(0);
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    const fresh = makeFile("c.zip");
    store.put(fresh);
    slow.release();
    await refresh;
    expect(store.find(gone.id)).toBeNull();
    expect(store.find(kept.id)?.visibility).toBe("private");
    expect(store.find(fresh.id)?.name).toBe("c.zip");
  });

  test("a search also finds files by what their tile is called", async () => {
    const picture = (name: string) =>
      makeFile(name, { mime_type: "image/png" });
    start(
      [
        "v2-before-orders.png",
        "v2-after-orders.png",
        "v2-after-orders-dark.png",
        "posts.png",
      ].map(picture),
    );
    await load();
    expect(names({ q: "v2-orders" })).toHaveLength(3);
    expect(names({ q: "before-orders" })).toEqual(["v2-before-orders.png"]);
    // A pattern is about the name as it is written.
    expect(names({ q: "v2-orders*" })).toEqual([]);
  });

  test("a failed refresh keeps what is on screen", async () => {
    start([makeFile("a.zip")]);
    await load();
    server.answer("GET", LIBRARY_PATH, () =>
      Promise.reject(new TypeError("offline")),
    );
    await load(0);
    expect(names()).toEqual(["a.zip"]);
    expect(store.view(everything)).toMatchObject({
      failed: false,
      settled: true,
    });
  });

  test("a member's own files never include someone else's", async () => {
    start(
      [
        makeFile("mine", { owner_id: sam.id }),
        makeFile("shared", { owner_id: ada.id }),
      ],
      { viewer: sam },
    );
    await load();
    expect(names({ mine: true })).toEqual(["mine"]);
    expect(store.summary(true)?.count).toBe(1);
  });

  test("leaving stops the request, and its answer changes nothing", async () => {
    start([makeFile("a.zip")]);
    const slow = server.hold("GET", LIBRARY_PATH);
    void load();
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    store.dispose();
    slow.release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(server.sent("GET", LIBRARY_PATH)[0]!.signal!.aborted).toBe(true);
    expect(names()).toEqual([]);
    expect(server.sent("GET", "/api/files")).toEqual([]);
  });
});
