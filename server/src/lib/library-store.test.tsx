import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  ada,
  FakeServer,
  json,
  makeFile,
  problem,
  sam,
} from "@/testing/fake-server";
import {
  filesApiPath,
  parseLibraryQuery,
  type LibraryQuery,
} from "@/lib/library-query";
import { ResponseCache } from "@/lib/response-cache";
import type { FileMetadata } from "@/lib/types";
import { LibraryStore } from "./library-store";

const everything = parseLibraryQuery(new URLSearchParams(), "admin");
const query = (change: Partial<LibraryQuery>) => ({ ...everything, ...change });

let server: FakeServer;
let store: LibraryStore;

/** A library too large to send whole, which is loaded list by list. The
 * other kind is in library-whole.test.tsx. */
function start(files: FileMetadata[], options = {}) {
  server = new FakeServer(files, options);
  server.tooMany = true;
  vi.stubGlobal("fetch", server.fetch);
  store = new LibraryStore(new ResponseCache(), server.viewer!);
}

const names = (change: Partial<LibraryQuery> = {}) =>
  store.view(query(change)).items.map((file) => file.name);
const load = (change: Partial<LibraryQuery> = {}, maximumAgeMs?: number) =>
  store.load(query(change), { maximumAgeMs });
const lists = () => server.sent("GET", "/api/files").length;

beforeEach(() => start([]));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("what shows before and after the server answers", () => {
  test("files already loaded answer first, the server's answer replaces them", async () => {
    server.files = [
      makeFile("a.png", { tags: ["bcu"], mime_type: "image/png" }),
      makeFile("b.zip"),
      makeFile("c.png", { tags: ["bcu"], mime_type: "image/png" }),
    ];
    server.pageSize = 2;
    await load();
    expect(names()).toEqual(["a.png", "b.zip"]);
    // Only one of the two tagged files is known, and it says so.
    expect(store.view(query({ tag: "bcu" }))).toMatchObject({
      settled: false,
      more: false,
    });
    expect(names({ tag: "bcu" })).toEqual(["a.png"]);
    await load({ tag: "bcu" });
    expect(names({ tag: "bcu" })).toEqual(["a.png", "c.png"]);
    expect(store.view(query({ tag: "bcu" })).settled).toBe(true);
  });

  test("with every file loaded, a filter that finds nothing is known at once", async () => {
    server.files = [makeFile("a.zip")];
    await load();
    expect(store.view(query({ q: "nothing" }))).toMatchObject({
      items: [],
      settled: true,
    });
    // Mine is a part of everyone's, never the other way around.
    start([makeFile("a.zip")]);
    await load({ mine: true });
    expect(store.view(query({ q: "nothing", mine: true })).settled).toBe(true);
    expect(store.view(query({ q: "nothing" })).settled).toBe(false);
  });

  test("a list just loaded is not asked for again, an old one is", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    server.files = [makeFile("a.zip")];
    await load();
    await load();
    expect(lists()).toBe(1);
    vi.advanceTimersByTime(6_000);
    server.files = [
      makeFile("new.zip", { created_at: "2030-01-01" }),
      ...server.files,
    ];
    await load();
    expect(names()).toEqual(["new.zip", "a.zip"]);
  });

  test("asking twice at the same time sends one request", async () => {
    await Promise.all([load(), load(), load()]);
    expect(lists()).toBe(1);
  });
});

describe("failures", () => {
  test("a first load that fails says so, and a retry recovers", async () => {
    server.files = [makeFile("a.zip")];
    server.answer("GET", "/api/files", () => problem(500), 1);
    await load();
    expect(store.view(everything)).toMatchObject({
      failed: true,
      settled: false,
    });
    await load();
    expect(store.view(everything)).toMatchObject({
      failed: false,
      settled: true,
    });
    expect(names()).toEqual(["a.zip"]);
  });

  test("a refresh that fails keeps the files on screen", async () => {
    server.files = [makeFile("a.zip")];
    await load();
    server.answer("GET", "/api/files", () =>
      Promise.reject(new TypeError("offline")),
    );
    await load({}, 0);
    expect(names()).toEqual(["a.zip"]);
    expect(store.view(everything).failed).toBe(false);
  });
});

describe("long lists", () => {
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => makeFile(`${index}.zip`));

  test("pages follow each other without gaps or repeats, then stop", async () => {
    server.files = many(5);
    server.pageSize = 2;
    await load();
    expect(store.view(everything).more).toBe(true);
    // A file added meanwhile pushes the last one onto the next page.
    server.files = [
      makeFile("new.zip", { created_at: "2030-01-01" }),
      ...server.files,
    ];
    await store.loadMore(everything);
    expect(names()).toEqual(["0.zip", "1.zip", "2.zip"]);
    await store.loadMore(everything);
    expect(names()).toEqual(["0.zip", "1.zip", "2.zip", "3.zip", "4.zip"]);
    expect(store.view(everything).more).toBe(false);
    const asked = lists();
    await store.loadMore(everything);
    expect(lists()).toBe(asked);
  });

  test("a refresh keeps the pages already scrolled to", async () => {
    server.files = many(6);
    server.pageSize = 2;
    await load();
    await store.loadMore(everything);
    server.files = [
      makeFile("new.zip", { created_at: "2030-01-01" }),
      ...server.files,
    ];
    await load({}, 0);
    expect(names().slice(0, 5)).toEqual([
      "new.zip",
      "0.zip",
      "1.zip",
      "2.zip",
      "3.zip",
    ]);
    // The next page still starts where the last one ended.
    await store.loadMore(everything);
    expect(names().slice(-2)).toEqual(["4.zip", "5.zip"]);
  });

  test("a refresh reaches every page: deleted, changed and finished files", async () => {
    server.files = many(8);
    server.pageSize = 2;
    await load();
    for (let page = 0; page < 3; page += 1) await store.loadMore(everything);
    expect(names()).toHaveLength(8);
    // Somebody else deletes one far down and closes another.
    server.files = server.files
      .filter((file) => file.name !== "5.zip")
      .map((file) =>
        file.name === "6.zip" ? { ...file, visibility: "private" } : file,
      );
    await load({}, 0);
    expect(names()).toEqual([0, 1, 2, 3, 4, 6, 7].map((each) => `${each}.zip`));
    expect(store.view(everything).items[5]!.visibility).toBe("private");
    expect(store.view(everything).more).toBe(false);
  });

  test("a file deleted or changed between two pages of a refresh stays that way", async () => {
    server.files = many(4);
    server.pageSize = 2;
    await load();
    await store.loadMore(everything);
    const slow = server.hold("GET", ({ params }) => params.has("cursor"));
    const refresh = load({}, 0);
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    const [first, second] = store.view(everything).items;
    store.remove(first!.id);
    store.put({ ...second!, tags: ["bcu"], updated_at: "2030-01-01" });
    slow.release();
    await refresh;
    expect(names()).toEqual(["1.zip", "2.zip", "3.zip"]);
    expect(store.view(everything).items[0]!.tags).toEqual(["bcu"]);
  });

  test("a refresh for pictures asks no further than the last one missing", async () => {
    server.files = many(8);
    server.pageSize = 2;
    await load();
    for (let page = 0; page < 3; page += 1) await store.loadMore(everything);
    const asked = lists();
    await store.load(everything, { maximumAgeMs: 0, through: 3 });
    expect(lists() - asked).toBe(2);
    expect(names()).toHaveLength(8);
  });

  test("a short refresh leaves no hole when many files came from elsewhere", async () => {
    server.files = many(3);
    server.pageSize = 2;
    await load();
    await store.loadMore(everything);
    expect(store.view(everything).more).toBe(false);
    // One is uploaded here after five were somewhere else.
    const elsewhere = [5, 4, 3, 2, 1].map((each) =>
      makeFile(`new${each}.zip`, { created_at: `2030-01-0${each}` }),
    );
    const own = makeFile("own.zip", { created_at: "2030-01-06" });
    server.files = [own, ...elsewhere, ...server.files];
    store.put(own);
    await store.load(everything, { maximumAgeMs: 0, through: 1 });
    expect(names()).toEqual(server.files.map((file) => file.name));
    // From then on it is short again.
    const asked = lists();
    await store.load(everything, { maximumAgeMs: 0, through: 1 });
    expect(lists() - asked).toBe(1);
  });

  test("an edit that fails during a refresh doesn't hide what the refresh brought", async () => {
    const file = makeFile("a.png");
    server.files = [file];
    await load();
    const finished = { stored_image: { width: 12, height: 8 } };
    server.files = [{ ...file, ...finished, updated_at: "2030-01-01" }];
    const slow = server.hold("GET", "/api/files");
    const refresh = load({}, 0);
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    await store.change(
      file,
      (each) => ({ ...each, visibility: "private" }),
      () => Promise.resolve(),
    );
    const pending = store.change(
      file,
      (each) => ({ ...each, tags: ["bcu"] }),
      () => new Promise<void>((done) => setTimeout(done, 20)),
    );
    slow.release();
    await refresh;
    expect(store.view(everything).items[0]).toMatchObject({
      ...finished,
      tags: ["bcu"],
    });
    await pending;
    expect(store.view(everything).items[0]).toMatchObject({
      ...finished,
      tags: [],
      visibility: "public",
    });
  });

  test("a change that is refused brings the last file of a page back", async () => {
    server.files = many(5);
    server.pageSize = 2;
    await load({ visibility: "public" });
    const last = store.view(query({ visibility: "public" })).items[1]!;
    await store.change(
      last,
      (each) => ({ ...each, visibility: "private" }),
      () => Promise.resolve(),
    );
    expect(names({ visibility: "public" })).toEqual(["0.zip", "1.zip"]);
    // One from a page not loaded yet still waits for that page.
    store.put(server.files[3]!);
    expect(names({ visibility: "public" })).toEqual(["0.zip", "1.zip"]);
    await store.loadMore(query({ visibility: "public" }));
    expect(names({ visibility: "public" })).toHaveLength(4);
  });

  test("a file uploaded while the list is being refreshed stays", async () => {
    server.files = many(3);
    await load();
    const slow = server.hold("GET", "/api/files");
    const refresh = load({}, 0);
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    const upload = makeFile("new.zip", { created_at: "2030-01-01T00:00:00Z" });
    server.files = [upload, ...server.files];
    store.put(upload);
    slow.release();
    await refresh;
    expect(names()).toEqual(["new.zip", "0.zip", "1.zip", "2.zip"]);
    expect(names({ q: "nope" })).toEqual([]);
  });

  test("a page that fails can be asked for again", async () => {
    server.files = many(3);
    server.pageSize = 2;
    await load();
    server.answer("GET", "/api/files", () => problem(502), 1);
    await store.loadMore(everything);
    expect(store.view(everything)).toMatchObject({
      more: true,
      loadingMore: false,
    });
    await store.loadMore(everything);
    expect(names()).toEqual(["0.zip", "1.zip", "2.zip"]);
  });

  test("a next page that arrives after the list was replaced is dropped", async () => {
    server.files = many(5);
    server.pageSize = 2;
    await load();
    const slow = server.hold("GET", ({ params }) => params.has("cursor"));
    const more = store.loadMore(everything);
    // Everything known is gone and other files are there instead.
    server.files = ["x", "y", "z"].map((name) =>
      makeFile(name, { created_at: "2030-01-01" }),
    );
    server.pageSize = 1;
    await load({}, 0);
    slow.release();
    await more;
    expect(names().sort()).toEqual(["x", "y", "z"]);
    expect(store.view(everything).loadingMore).toBe(false);
  });
});

describe("changes made here", () => {
  test("a changed file moves to the lists it now belongs in, and out of the others", async () => {
    const file = makeFile("a.zip", { tags: ["old"] });
    server.files = [file, makeFile("b.zip", { tags: ["new"] })];
    await load();
    await load({ tag: "old" });
    await load({ tag: "new" });
    store.put({ ...file, tags: ["new"] });
    expect(names({ tag: "old" })).toEqual([]);
    expect(names({ tag: "new" })).toEqual(["a.zip", "b.zip"]);
    expect(names()).toEqual(["a.zip", "b.zip"]);
  });

  test("a slow list cannot bring back a deleted file or an old tag", async () => {
    const [gone, retagged] = [
      makeFile("gone.zip"),
      makeFile("a.zip", { tags: ["old"] }),
    ];
    server.files = [gone, retagged];
    await load();
    const slow = server.hold("GET", "/api/files");
    const refresh = load({}, 0);
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    store.remove(gone.id);
    store.put({
      ...retagged,
      tags: ["new"],
      updated_at: "2030-01-01T00:00:00.000Z",
    });
    slow.release();
    await refresh;
    expect(names()).toEqual(["a.zip"]);
    expect(store.find(retagged.id)?.tags).toEqual(["new"]);
    expect(store.find(gone.id)).toBeNull();
  });

  test("an answer about an older version never replaces a newer one", async () => {
    const file = makeFile("a.zip");
    server.files = [file];
    await load();
    store.put({
      ...file,
      visibility: "public",
      updated_at: "2030-01-01T00:00:02.000Z",
    });
    store.put({
      ...file,
      visibility: "private",
      updated_at: "2030-01-01T00:00:01.000Z",
    });
    expect(store.find(file.id)?.visibility).toBe("public");
  });

  test("a new upload opens with its picture once that is made", async () => {
    await load();
    const upload = makeFile("a.pdf", { mime_type: "application/pdf" });
    store.put(upload);
    server.files = [{ ...upload, stored_image: { width: 900, height: 1200 } }];
    await load({}, 0);
    expect(store.find(upload.id)?.stored_image).toEqual({
      width: 900,
      height: 1200,
    });
  });

  test("a file changed here and then elsewhere opens as it is now", async () => {
    const file = makeFile("a.zip", { tags: ["one"] });
    server.files = [file];
    await load();
    store.put({
      ...file,
      tags: ["two"],
      updated_at: "2030-01-01T00:00:00.000Z",
    });
    server.files = [
      { ...file, tags: ["three"], updated_at: "2030-01-02T00:00:00.000Z" },
    ];
    await load({}, 0);
    expect(store.find(file.id)?.tags).toEqual(["three"]);
  });

  test("a list that must be fresh is asked for again after an older request", async () => {
    server.files = [];
    await load();
    const old = server.hold("GET", "/api/files");
    void load({}, 0);
    await vi.waitFor(() => expect(old.asked()).toBe(true));
    const asked = lists();
    // Stored after the server looked, and nobody else will say so.
    void load({}, 0);
    void load({}, 0);
    expect(lists()).toBe(asked);
    old.release();
    server.files = [makeFile("a.zip")];
    await vi.waitFor(() => expect(names()).toEqual(["a.zip"]));
    expect(lists()).toBe(asked + 1);
  });

  test("a file that was out of reach for a while comes back", async () => {
    const file = makeFile("a.zip");
    server.files = [file];
    await load();
    server.files = [];
    await store.recheck(file.id);
    expect(names()).toEqual([]);
    expect(store.find(file.id)).toBeNull();
    server.files = [file];
    await load({}, 0);
    expect(names()).toEqual(["a.zip"]);
    // One deleted here stays away, whatever a slow answer says.
    store.remove(file.id);
    await load({}, 0);
    expect(names()).toEqual([]);
  });

  test("a late answer about a deleted file does not bring it back", async () => {
    const file = makeFile("a.zip");
    server.files = [file];
    await load();
    store.remove(file.id);
    store.put({
      ...file,
      tags: ["bcu"],
      updated_at: "2030-01-01T00:00:00.000Z",
    });
    expect(names()).toEqual([]);
    expect(store.find(file.id)).toBeNull();
  });

  test("a new upload is first in the lists it belongs to and in no other", async () => {
    server.files = [makeFile("a.png", { mime_type: "image/png" })];
    await load();
    await load({ kind: "image" });
    await load({ kind: "video" });
    store.put(
      makeFile("new.png", { mime_type: "image/png", created_at: "2030-01-01" }),
    );
    expect(names()).toEqual(["new.png", "a.png"]);
    expect(names({ kind: "image" })).toEqual(["new.png", "a.png"]);
    expect(names({ kind: "video" })).toEqual([]);
  });

  test("an old file is not put at the end while more are still to load", async () => {
    server.files = [makeFile("a.zip"), makeFile("b.zip"), makeFile("c.zip")];
    server.pageSize = 1;
    await load();
    store.put({ ...server.files[2]!, visibility: "private" });
    expect(names()).toEqual(["a.zip"]);
    await store.loadMore(everything);
    await store.loadMore(everything);
    expect(names()).toEqual(["a.zip", "b.zip", "c.zip"]);
  });
});

describe("many lists", () => {
  test("the list on screen survives opening a great many others", async () => {
    server.files = Array.from({ length: 4 }, (_, index) =>
      makeFile(`${index}.zip`),
    );
    server.pageSize = 2;
    await load();
    await store.loadMore(everything);
    for (let index = 0; index < 90; index += 1) {
      await load({ tag: `tag-${index}` });
      store.view(everything);
    }
    expect(names()).toEqual(["0.zip", "1.zip", "2.zip", "3.zip"]);
  });

  test("a list forgotten along the way is asked for again, not shown as it was", async () => {
    const file = makeFile("deleted.zip");
    server.files = [file, makeFile("kept.zip")];
    const path = filesApiPath(everything);
    store = new LibraryStore(
      new ResponseCache({ [path]: await server.respond(path) }, Date.now()),
      ada,
    );
    expect(names()).toEqual(["deleted.zip", "kept.zip"]);
    store.remove(file.id);
    server.files = server.files.slice(1);
    for (let index = 0; index < 90; index += 1) await load({ q: `q${index}` });
    expect(names()).not.toContain("deleted.zip");
    await load();
    expect(names()).toEqual(["kept.zip"]);
    expect(store.view(everything).settled).toBe(true);
  });
});

describe("one person at a time", () => {
  test("a guess for my files never includes someone else's", async () => {
    server.files = [
      makeFile("mine.zip", { owner_id: ada.id }),
      makeFile("theirs.zip", { owner_id: sam.id }),
    ];
    await load();
    expect(names({ mine: true })).toEqual(["mine.zip"]);
  });

  test("leaving stops requests on their way, and their answers change nothing", async () => {
    server.files = [makeFile("a.zip")];
    const slow = server.hold("GET", "/api/files");
    const loading = load();
    const counting = store.loadSummary(false);
    const heard = vi.fn();
    store.subscribe(heard);
    store.dispose();
    expect(server.requests.map((each) => each.signal?.aborted)).toEqual([
      true,
      true,
    ]);
    slow.release();
    await Promise.all([loading, counting]);
    expect(names()).toEqual([]);
    expect(store.view(everything).failed).toBe(false);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("tag counts", () => {
  test("a refresh that fails keeps the last counts", async () => {
    server.files = [makeFile("a.zip", { tags: ["bcu"] })];
    await store.loadSummary(false);
    server.answer("GET", "/api/tags", () => problem(500));
    await store.loadSummary(false);
    expect(store.summary(false)?.tags.map((tag) => tag.name)).toEqual(["bcu"]);
    expect(store.summary(true)).toBeNull();
  });

  test("only the newest answer counts when two are on their way", async () => {
    const slow = server.hold("GET", "/api/tags");
    const first = store.loadSummary(false);
    server.files = [makeFile("a.zip")];
    await store.loadSummary(false);
    slow.release(json(200, { count: 99, bytes: 0, untagged: null, tags: [] }));
    await first;
    expect(store.summary(false)?.count).toBe(1);
  });
});
