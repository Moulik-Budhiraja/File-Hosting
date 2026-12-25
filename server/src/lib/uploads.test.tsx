import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { onUnauthorized } from "@/lib/api";
import type { FileMetadata } from "@/lib/types";
import { makeFile } from "@/testing/fake-server";
import { FakeUpload } from "@/testing/fake-uploads";
import { UploadQueue } from "./uploads";

const pick = (name: string, type = "text/plain") => ({
  file: new File(["12345"], name, { type }),
  name,
});

let stored: FileMetadata[];
let unsure: number;
let queue: UploadQueue;

beforeEach(() => {
  FakeUpload.all = [];
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  stored = [];
  unsure = 0;
  queue = new UploadQueue(
    (file) => stored.push(file),
    () => (unsure += 1),
  );
});
afterEach(() => vi.unstubAllGlobals());

const states = () => queue.snapshot().map((each) => each.state);
const only = () => queue.snapshot()[0]!;
const sending = () => FakeUpload.open.map((each) => each.params.get("name"));

test("sends the file with its name, tags and access", () => {
  queue.add(
    [{ ...pick("a.txt"), name: "renamed & 100%.txt" }],
    ["web", "a+b"],
    "private",
  );
  const [request] = FakeUpload.all;
  expect(request!.method).toBe("POST");
  expect(request!.url.split("?")[0]).toBe("/api/files");
  expect(request!.params.get("name")).toBe("renamed & 100%.txt");
  expect(request!.params.getAll("tag")).toEqual(["web", "a+b"]);
  expect(request!.params.get("visibility")).toBe("private");
  expect(request!.headers["content-type"]).toBe("text/plain");
  expect((request!.body as File).name).toBe("a.txt");
});

test("a file of no known type is sent as plain bytes", () => {
  queue.add([pick("LICENSE", "")], [], "public");
  expect(FakeUpload.all[0]!.headers["content-type"]).toBe(
    "application/octet-stream",
  );
});

test("three go at a time, and the next starts as soon as one ends", () => {
  queue.add(
    ["1", "2", "3", "4", "5"].map((name) => pick(name)),
    [],
    "public",
  );
  expect(sending()).toEqual(["1", "2", "3"]);
  FakeUpload.open[1]!.store(makeFile("2"));
  expect(sending()).toEqual(["1", "3", "4"]);
  FakeUpload.open[0]!.lose();
  expect(sending()).toEqual(["3", "4", "5"]);
  expect(states()).toEqual(["failed", "done", "sending", "sending", "sending"]);
  expect(stored.map((file) => file.name)).toEqual(["2"]);
});

test("a set added while another uploads joins it", () => {
  queue.add([pick("1")], ["a"], "public");
  queue.add([pick("2")], ["b"], "private");
  expect(queue.snapshot().map((each) => each.name)).toEqual(["1", "2"]);
  expect(FakeUpload.all.map((each) => each.params.get("tag"))).toEqual([
    "a",
    "b",
  ]);
});

test("progress is the bytes sent so far", () => {
  queue.add([pick("1")], [], "public");
  FakeUpload.all[0]!.progress(3);
  expect(only().sent).toBe(3);
});

describe("when it does not work", () => {
  test.each<[number, unknown, string, boolean]>([
    [413, null, "Too large", false],
    [507, null, "Server is out of space", true],
    [400, { error: { message: "Name is taken" } }, "Name is taken", true],
    [400, "<html>", "Not stored", true],
    [502, "<html>", "Unconfirmed. Check the list before retrying.", true],
  ])("a %i answer (%j) says %s", (status, body, said, retry) => {
    queue.add([pick("1")], [], "public");
    FakeUpload.all[0]!.answer(status, body);
    expect(only()).toMatchObject({ state: "failed", problem: said, retry });
    expect(only().unsure).toBe(said.startsWith("Unconfirmed"));
    expect(stored).toEqual([]);
  });

  test("a lost connection never claims nothing was stored", () => {
    queue.add([pick("1")], [], "public");
    FakeUpload.all[0]!.lose();
    expect(only()).toMatchObject({
      problem: "Connection lost. Check the list before retrying.",
      unsure: true,
    });
    expect(unsure).toBe(1);
    queue.retry(only().id);
    expect(only().unsure).toBe(false);
  });

  test("an ended session asks to sign in, not for a bearer token", () => {
    const expired = vi.fn();
    const stop = onUnauthorized(expired);
    queue.add([pick("1")], [], "public");
    FakeUpload.all[0]!.answer(401, {
      error: { message: "A valid bearer token is required" },
    });
    stop();
    expect(expired).toHaveBeenCalledOnce();
    expect(only().problem).toBe(
      "Your session expired. Sign in and upload it again.",
    );
  });

  test("trying again sends the same file with the same choices", () => {
    queue.add([{ ...pick("1"), name: "new name" }], ["web"], "private");
    const [first] = FakeUpload.all;
    first!.progress(4);
    first!.lose();
    queue.retry(only().id);
    expect(only()).toMatchObject({ state: "sending", sent: 0, problem: null });
    const [, second] = FakeUpload.all;
    expect(second!.url).toBe(first!.url);
    expect(second!.body).toBe(first!.body);
    second!.store(makeFile("new name"));
    expect(states()).toEqual(["done"]);
  });

  test("a stored file counts as done even if its answer can't be read", () => {
    queue.add([pick("1")], [], "public");
    FakeUpload.all[0]!.answer(201, "<html>");
    expect(states()).toEqual(["done"]);
  });
});

describe("stopping", () => {
  test("cancel stops what is left and starts nothing new", () => {
    queue.add(
      ["1", "2", "3", "4"].map((name) => pick(name)),
      [],
      "public",
    );
    FakeUpload.all[0]!.answer(400, null);
    queue.cancel();
    expect(FakeUpload.open).toEqual([]);
    expect(FakeUpload.all).toHaveLength(4);
    // What failed stays listed, so it can still be sent again.
    expect(queue.snapshot().map((each) => each.name)).toEqual(["1"]);
    expect(queue.active).toBe(false);
  });

  test("an upload that was cancelled cannot report back", () => {
    queue.add([pick("1")], [], "public");
    const [request] = FakeUpload.all;
    queue.cancel();
    request!.progress(5);
    request!.lose();
    expect(queue.snapshot()).toEqual([]);
  });

  test("leaving stops every upload", () => {
    queue.add([pick("1"), pick("2")], [], "public");
    queue.dispose();
    expect(FakeUpload.all.map((each) => each.state)).toEqual([
      "aborted",
      "aborted",
    ]);
  });

  test("the next upload keeps what failed, and drops what was stored", () => {
    queue.add([pick("1"), pick("2")], [], "public");
    FakeUpload.all[0]!.store(makeFile("1"));
    FakeUpload.all[1]!.lose();
    queue.add([pick("3")], [], "public");
    expect(queue.snapshot().map(({ name, state }) => [name, state])).toEqual([
      ["2", "failed"],
      ["3", "sending"],
    ]);
  });

  test("finished rows clear, and never while something is uploading", () => {
    queue.add([pick("1"), pick("2")], [], "public");
    FakeUpload.all[0]!.store(makeFile("1"));
    queue.clear();
    expect(queue.snapshot()).toHaveLength(2);
    FakeUpload.all[1]!.store(makeFile("2"));
    queue.clear();
    expect(queue.snapshot()).toEqual([]);
  });
});
