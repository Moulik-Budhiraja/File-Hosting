import { afterEach, describe, expect, test, vi } from "vitest";

import { doubtSession, settleSession } from "@/lib/api";
import { parseLibraryQuery } from "@/lib/library-query";
import { changesAreUnsaved, LibraryStore } from "@/lib/library-store";
import { ResponseCache } from "@/lib/response-cache";
import type { FileMetadata } from "@/lib/types";
import { ada, FakeServer, makeFile, problem, sam } from "@/testing/fake-server";
import { toSets } from "@/lib/sets";
import {
  changeTag,
  comparisonLink,
  deleteFiles,
  setAccess,
  toMarkdown,
  transferTo,
} from "./file-actions";

const everything = parseLibraryQuery(new URLSearchParams(), "admin");
const lost = () => Promise.reject(new TypeError("network response lost"));

async function start(files: FileMetadata[]) {
  const server = new FakeServer(files);
  vi.stubGlobal("fetch", server.fetch);
  const store = new LibraryStore(new ResponseCache(), ada);
  await store.load(everything);
  const names = () => store.view(everything).items.map((file) => file.name);
  return { server, store, names };
}

const path = (file: FileMetadata) => `/api/files/${file.id}`;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("access", () => {
  test("shows at once and is sent once for every file", async () => {
    const [open, closed] = [
      makeFile("a.zip"),
      makeFile("b.zip", { visibility: "private" }),
    ];
    const { server, store } = await start([open, closed]);
    const slow = server.hold("PATCH", path(open));
    const work = setAccess(store, [open, closed], "private");
    expect(store.find(open.id)?.visibility).toBe("private");
    slow.release();
    expect(await work).toBeNull();
    expect(server.sent("PATCH").map(({ url, body }) => [url, body])).toEqual([
      [path(open), { visibility: "private" }],
      [path(closed), { visibility: "private" }],
    ]);
  });

  test.each<[number, string, string]>([
    [400, "Visibility is not allowed", "Visibility is not allowed."],
    [400, "Try later.", "Try later."],
    [403, "Administrator access is required", "Admin account required."],
  ])("a %i refusal is undone and explained", async (status, message, said) => {
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    server.answer("PATCH", path(file), () => problem(status, message));
    expect(await setAccess(store, [file], "private")).toBe(said);
    expect(store.find(file.id)?.visibility).toBe("public");
  });

  test("a refusal is undone even when nothing more can be asked", async () => {
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    server.answer("PATCH", path(file), () => problem(400, "No"));
    server.answer("GET", path(file), lost);
    expect(await setAccess(store, [file], "private")).toBe("No.");
    expect(store.find(file.id)?.visibility).toBe("public");
  });

  test("a lost answer is settled by looking at the file itself", async () => {
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    server.answer("PATCH", path(file), () => {
      server.files = [{ ...file, visibility: "private" }];
      return lost();
    });
    expect(await setAccess(store, [file], "private")).toBeNull();
    expect(store.find(file.id)?.visibility).toBe("private");
  });

  test("without an answer the old state shows, and nothing is promised", async () => {
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    server.answer("PATCH", path(file), lost);
    server.answer("GET", path(file), lost, 1);
    const unreachable = await setAccess(store, [file], "private");
    expect(unreachable).toMatch(/may or may not be saved/);
    expect(unreachable).not.toMatch(/nothing was changed/i);
    expect(store.find(file.id)?.visibility).toBe("public");
    // Reached this time, and the server says that it failed.
    server.answer("PATCH", path(file), () => problem(500));
    expect(await setAccess(store, [file], "private")).toBe(
      "The change didn't go through. Try again.",
    );
    expect(store.find(file.id)?.visibility).toBe("public");
  });

  test.each([
    ["the connection was lost", lost],
    ["a proxy gave up", () => new Response("Gateway timeout", { status: 504 })],
  ])(
    "when %s, a change saved after all shows a little later",
    async (_, answer) => {
      vi.useFakeTimers();
      const file = makeFile("a.zip");
      const { server, store, names } = await start([file]);
      server.answer("PATCH", path(file), answer);
      server.answer("DELETE", path(file), answer);
      // The record is still the old one, which proves nothing yet.
      expect(await setAccess(store, [file], "private")).toMatch(
        /may or may not be saved/,
      );
      expect(store.find(file.id)?.visibility).toBe("public");
      server.files = [
        { ...file, visibility: "private", updated_at: "2030-01-01T00:00:00Z" },
      ];
      await vi.advanceTimersByTimeAsync(5_000);
      expect(store.find(file.id)?.visibility).toBe("private");
      expect(await deleteFiles(store, [file])).toMatch(
        /may or may not have been deleted/,
      );
      expect(names()).toEqual(["a.zip"]);
      // Even one that takes longer than the first look. The counts follow.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(names()).toEqual(["a.zip"]);
      await store.loadSummary(true);
      expect(store.summary(true)?.count).toBe(1);
      server.files = [];
      await vi.advanceTimersByTimeAsync(25_000);
      expect(names()).toEqual([]);
      expect(store.summary(true)?.count).toBe(0);
    },
  );

  test("closing the page is questioned until the server has confirmed every change", async () => {
    const files = Array.from({ length: 7 }, (_, index) =>
      makeFile(`${index}.zip`),
    );
    const { server, store } = await start(files);
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      expect(changesAreUnsaved()).toBe(event.defaultPrevented);
      return event.defaultPrevented;
    };
    const slow = files.map((file) => server.hold("PATCH", path(file)));
    expect(leave()).toBe(false);
    const work = setAccess(store, files, "private");
    expect(leave()).toBe(true);
    await vi.waitFor(() => expect(server.sent("PATCH")).toHaveLength(6));
    for (const each of slow.slice(0, 6)) each.release();
    await vi.waitFor(() => expect(server.sent("PATCH")).toHaveLength(7));
    expect(leave()).toBe(true);
    slow[6]!.release();
    expect(await work).toBeNull();
    expect(leave()).toBe(false);

    // Nothing is sent while it is unclear who is signed in.
    doubtSession(() => new Promise(() => undefined));
    const held = setAccess(store, [store.find(files[0]!.id)!], "public");
    await new Promise((done) => setTimeout(done, 5));
    expect(server.sent("PATCH")).toHaveLength(7);
    expect(leave()).toBe(true);
    settleSession({ replaced: false });
    expect(await held).toBeNull();
    expect(leave()).toBe(false);

    // A refusal is an answer too.
    server.answer("DELETE", path(files[1]!), () => problem(409, "Locked"));
    const refused = deleteFiles(store, [files[1]!]);
    expect(leave()).toBe(true);
    expect(await refused).toBe("Locked.");
    expect(leave()).toBe(false);

    // Nobody is asked to stay for what can't be sent any more.
    server.hold("PATCH", path(files[2]!));
    void setAccess(store, [store.find(files[2]!.id)!], "public");
    expect(leave()).toBe(true);
    store.dispose();
    expect(leave()).toBe(false);
  });

  test("nothing is looked at again once the page has gone to someone else", async () => {
    vi.useFakeTimers();
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    server.answer("PATCH", path(file), lost);
    await setAccess(store, [file], "private");
    const asked = server.sent("GET").length;
    store.dispose();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(server.sent("GET")).toHaveLength(asked);
  });

  test("a file out of reach leaves the list, and is back once it can be seen", async () => {
    const [gone, kept] = [makeFile("gone.zip"), makeFile("kept.zip")];
    const { server, store, names } = await start([gone, kept]);
    server.files = [kept];
    expect(await setAccess(store, [gone], "private")).toBe(
      "This file no longer exists or you don't have access.",
    );
    expect(names()).toEqual(["kept.zip"]);
    server.files = [gone, kept];
    await store.load(everything, { maximumAgeMs: 0 });
    expect(names()).toContain("gone.zip");
  });

  test("for many files, those that failed are counted and only they go back", async () => {
    const files = Array.from({ length: 9 }, (_, index) =>
      makeFile(`${index}.zip`),
    );
    const { server, store } = await start(files);
    for (const file of [files[2]!, files[8]!])
      server.answer("PATCH", path(file), () => problem(409, "Locked"));
    expect(await setAccess(store, files, "protected")).toBe(
      "2 of 9 files weren't changed. Locked.",
    );
    expect(files.map((file) => store.find(file.id)?.visibility)).toEqual(
      files.map((_, index) =>
        index === 2 || index === 8 ? "public" : "protected",
      ),
    );
  });

  test("closing many files and opening them straight away leaves all open", async () => {
    // More than are sent at a time, so some haven't left yet.
    const files = Array.from({ length: 10 }, (_, index) =>
      makeFile(`${index}.zip`),
    );
    const { server, store } = await start(files);
    const now = () => files.map((file) => store.find(file.id)!);
    const slow = server.hold("PATCH", path(files[0]!));
    const closing = setAccess(store, files, "private");
    expect(new Set(now().map((file) => file.visibility))).toEqual(
      new Set(["private"]),
    );
    const opening = setAccess(store, now(), "public");
    slow.release();
    expect(await Promise.all([closing, opening])).toEqual([null, null]);
    for (const list of [now(), server.files])
      expect(list.filter((file) => file.visibility !== "public")).toEqual([]);
  });

  test("quick changes to one file show at once and are sent in order", async () => {
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    const slow = server.hold("PATCH", path(file));
    const shown = () => store.find(file.id);
    const first = changeTag(store, [file], "add", "one");
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    const second = changeTag(store, [shown()!], "add", "two");
    const third = setAccess(store, [shown()!], "protected");
    expect(shown()).toMatchObject({
      tags: ["one", "two"],
      visibility: "protected",
    });
    expect(server.sent("PATCH")).toHaveLength(1);
    // A refresh meanwhile knows nothing of what is still on its way.
    await store.load(everything, { maximumAgeMs: 0 });
    expect(shown()?.tags).toEqual(["one", "two"]);
    slow.release();
    expect(await Promise.all([first, second, third])).toEqual([
      null,
      null,
      null,
    ]);
    const saved = { tags: ["one", "two"], visibility: "protected" };
    expect(server.files[0]).toMatchObject(saved);
    expect(shown()).toMatchObject(saved);
  });

  test("changes made with no connection all go back to what was saved", async () => {
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    server.answer("PATCH", path(file), lost);
    server.answer("GET", path(file), lost);
    const first = setAccess(store, [file], "protected");
    const second = setAccess(store, [store.find(file.id)!], "private");
    expect(store.find(file.id)?.visibility).toBe("private");
    await Promise.all([first, second]);
    // It is still open to anyone, so it must say so.
    expect(store.find(file.id)?.visibility).toBe("public");
  });

  test("two quick changes that are both refused leave the file as it was", async () => {
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    server.answer("PATCH", path(file), () => problem(400, "No"));
    const first = setAccess(store, [file], "private");
    const second = changeTag(store, [store.find(file.id)!], "add", "bcu");
    expect(await Promise.all([first, second])).toEqual(["No.", "No."]);
    expect(store.find(file.id)).toMatchObject({
      visibility: "public",
      tags: [],
    });
  });

  test("a late failure does not undo a change made after it", async () => {
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    let refuse!: (answer: Response) => void;
    server.answer(
      "PATCH",
      path(file),
      () => new Promise((done) => (refuse = done)),
      1,
    );
    const first = setAccess(store, [file], "private");
    await vi.waitFor(() => expect(refuse).toBeTruthy());
    const second = changeTag(store, [store.find(file.id)!], "add", "bcu");
    refuse(problem(400, "No"));
    expect(await first).toBe("No.");
    expect(store.find(file.id)?.tags).toEqual(["bcu"]);
    expect(await second).toBeNull();
    expect(store.find(file.id)).toMatchObject({
      visibility: "public",
      tags: ["bcu"],
    });
  });
});

describe("tags", () => {
  test("adding leaves one tag, whatever the capitals", async () => {
    const [has, lacks] = [
      makeFile("a.zip", { tags: ["BCU"] }),
      makeFile("b.zip", { tags: ["z"] }),
    ];
    const { server, store } = await start([has, lacks]);
    expect(await changeTag(store, [has, lacks], "add", "bcu")).toBeNull();
    expect(server.sent("PATCH").map(({ url, body }) => [url, body])).toEqual([
      [path(has), { tags: { operation: "add", values: ["bcu"] } }],
      [path(lacks), { tags: { operation: "add", values: ["bcu"] } }],
    ]);
    expect(store.find(has.id)?.tags).toEqual(["BCU"]);
    expect(store.find(lacks.id)?.tags).toEqual(["bcu", "z"]);
  });

  test("removing takes off that tag alone, and a failure puts it back", async () => {
    const [good, bad] = [
      makeFile("a.zip", { tags: ["bcu", "web"] }),
      makeFile("b.zip", { tags: ["bcu", "web"] }),
    ];
    const { server, store } = await start([good, bad]);
    server.answer("PATCH", path(bad), () => problem(500));
    expect(await changeTag(store, [good, bad], "remove", "bcu")).toMatch(
      /^1 of 2 files weren't changed\. .*didn't go through/,
    );
    expect(store.find(good.id)?.tags).toEqual(["web"]);
    expect(store.find(bad.id)?.tags).toEqual(["bcu", "web"]);
  });
});

test.each([
  [400, "Owner must be an active user", "Owner must be an active user."],
  [400, "Owner is required.", "Owner is required."],
  [403, "Administrator access is required", "Admin account required."],
])(
  "a %i on changing the owner reads as one sentence",
  async (status, message, said) => {
    const file = makeFile("a.zip");
    const { server, store } = await start([file]);
    server.answer("PATCH", path(file), () => problem(status, message), 1);
    expect(await transferTo(store, file, sam.id)).toBe(said);
    expect(store.find(file.id)?.owner_id).toBe(ada.id);
    expect(await transferTo(store, file, sam.id)).toBeNull();
    expect(server.sent("PATCH").at(-1)?.body).toEqual({ owner_id: sam.id });
    expect(store.find(file.id)?.owner_id).toBe(sam.id);
  },
);

describe("deleting", () => {
  test("files leave every list once the server has deleted them, not before", async () => {
    const file = makeFile("a.zip");
    const { server, store, names } = await start([file, makeFile("b.zip")]);
    const slow = server.hold("DELETE", path(file));
    const work = deleteFiles(store, [file]);
    await vi.waitFor(() => expect(slow.asked()).toBe(true));
    expect(names()).toEqual(["a.zip", "b.zip"]);
    slow.release();
    expect(await work).toBeNull();
    expect(names()).toEqual(["b.zip"]);
  });

  test("a lost answer counts as deleted when the file is gone", async () => {
    const file = makeFile("a.zip");
    const { server, store, names } = await start([file]);
    server.answer("DELETE", path(file), () => {
      server.files = [];
      return lost();
    });
    expect(await deleteFiles(store, [file])).toBeNull();
    expect(names()).toEqual([]);
  });

  test("a delete the server failed at says the file is still there", async () => {
    const file = makeFile("a.zip");
    const { server, store, names } = await start([file]);
    server.answer("DELETE", path(file), () => problem(503));
    expect(await deleteFiles(store, [file])).toMatch(/still there/);
    expect(names()).toEqual(["a.zip"]);
  });

  test("with no answer at all, neither outcome is claimed", async () => {
    const file = makeFile("a.zip");
    const { server, store, names } = await start([file]);
    server.answer("DELETE", path(file), lost);
    server.answer("GET", path(file), lost);
    expect(await deleteFiles(store, [file])).toMatch(
      /may or may not have been deleted/,
    );
    expect(names()).toEqual(["a.zip"]);
  });

  test("trying again after some failed only asks about those", async () => {
    const files = [makeFile("a.zip"), makeFile("b.zip"), makeFile("c.zip")];
    const { server, store, names } = await start(files);
    server.answer("DELETE", path(files[1]!), () => problem(500), 1);
    expect(await deleteFiles(store, files)).toMatch(
      /^1 of 3 files weren't deleted\. /,
    );
    expect(names()).toEqual(["b.zip"]);
    const asked = server.sent("DELETE").length;
    expect(await deleteFiles(store, files)).toBeNull();
    expect(names()).toEqual([]);
    expect(server.sent("DELETE").length).toBe(asked + 1);
  });

  test("a file that was given to someone else stays in the list", async () => {
    const file = makeFile("a.zip");
    const { server, store, names } = await start([file]);
    server.files = [{ ...file, owner_id: sam.id, updated_at: "2030-01-01" }];
    server.answer("DELETE", path(file), () => problem(404));
    expect(await deleteFiles(store, [file])).toBe(
      "This file belongs to someone else now.",
    );
    await store.load(everything, { maximumAgeMs: 0 });
    expect(names()).toEqual(["a.zip"]);
    expect(store.find(file.id)?.owner_id).toBe(sam.id);
  });

  test("files nobody can vouch for are not counted as failures", async () => {
    const files = ["a", "b", "c", "d"].map((name) => makeFile(`${name}.zip`));
    const { server, store } = await start(files);
    const [, refused, unknown, late] = files.map(path);
    server.answer("PATCH", refused!, () => problem(409, "Locked"));
    server.answer("DELETE", refused!, () => problem(409, "Locked"));
    for (const method of ["PATCH", "DELETE", "GET"])
      for (const each of [unknown!, late!]) server.answer(method, each, lost);
    expect(await setAccess(store, files, "private")).toBe(
      "1 of 4 files weren't changed. Locked. 2 of 4 files may or may not have been changed.",
    );
    expect(await deleteFiles(store, files.slice(2))).toBe(
      "2 of 2 files may or may not have been deleted.",
    );
  });

  test("nothing more is deleted once the page has gone to someone else", async () => {
    const files = Array.from({ length: 10 }, (_, index) =>
      makeFile(`${index}.zip`),
    );
    const { server, store } = await start(files);
    const slow = files.map((file) => server.hold("DELETE", path(file)));
    void deleteFiles(store, files);
    await vi.waitFor(() => expect(server.sent("DELETE")).toHaveLength(6));
    store.dispose();
    for (const each of slow) each.release();
    await new Promise((done) => setTimeout(done, 20));
    expect(server.sent("DELETE")).toHaveLength(6);
  });

  test("a file that was already gone leaves the list too", async () => {
    const [gone, kept] = [makeFile("gone.zip"), makeFile("kept.zip")];
    const { server, store, names } = await start([gone, kept]);
    server.files = [kept];
    expect(await deleteFiles(store, [gone])).toMatch(/no longer exists/);
    expect(names()).toEqual(["kept.zip"]);
    // Or it was only out of reach. Then it is back, and can be deleted.
    server.files = [gone, kept];
    await store.load(everything, { maximumAgeMs: 0 });
    expect(names()).toContain("gone.zip");
    expect(await deleteFiles(store, [gone])).toBeNull();
    expect(server.files).toEqual([kept]);
  });
});

describe("a set as text", () => {
  const pictures = (...names: string[]) =>
    names.map((name) => makeFile(name, { mime_type: "image/png" }));
  const cell = ({ name, raw_url, preview_url }: FileMetadata) =>
    `[![${name}](${raw_url})](${preview_url})`;

  test("a comparison link names both files", () => {
    const [after, before] = pictures("a-after.png", "a-before.png");
    expect(comparisonLink({ after: after!, before: before! })).toBe(
      `https://files.test/${after!.id}?before=${before!.id}`,
    );
  });

  test("before is beside after, and a missing one leaves its cell empty", () => {
    const [after, before, dark] = pictures(
      "a-light-after.png",
      "a-light-before.png",
      "a-dark-after.png",
    );
    const [set] = toSets([after!, before!, dark!]);
    expect(toMarkdown(set!).split("\n")).toEqual([
      "| Before | After |",
      "| --- | --- |",
      `| ${cell(before!)} | ${cell(after!)} |`,
      `|  | ${cell(dark!)} |`,
    ]);
  });

  test("without before and after, light is beside dark", () => {
    const [light, dark] = pictures("a-light.png", "a-dark.png");
    expect(toMarkdown(toSets([light!, dark!])[0]!).split("\n")).toEqual([
      "| Light | Dark |",
      "| --- | --- |",
      `| ${cell(light!)} | ${cell(dark!)} |`,
    ]);
  });

  test("a video is a link, and a name can't break the table", () => {
    const files = ["a|b [1] after.mp4", "a|b [1] before.mp4"].map((name) =>
      makeFile(name, { mime_type: "video/mp4" }),
    );
    const rows = toMarkdown(toSets(files)[0]!).split("\n");
    expect(rows[2]).toBe(
      `| [a\\|b \\[1\\] before.mp4](${files[1]!.preview_url}) | [a\\|b \\[1\\] after.mp4](${files[0]!.preview_url}) |`,
    );
  });
});
