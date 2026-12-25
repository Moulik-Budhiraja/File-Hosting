import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import type { Client } from "@libsql/client";

import type { FileMetadata, LibraryResponse } from "@/lib/types";

import { GET as listFiles } from "../../app/api/files/route";
import { GET as getLibrary } from "../../app/api/library/route";
import { FileRepository } from "./database";
import { DERIVATIVE_REVISION } from "./image-derivative-contract";
import { LIBRARY_MAX_FILES } from "./library";
import { FileService } from "./service";
import { setFileServiceForTests } from "./singleton";
import type { Visibility } from "./types";

const TOKEN = "fixture-token-with-sufficient-entropy";

type Complete = Extract<LibraryResponse, { complete: true }>;

/** The records the columns stand for. */
function unpack({ files, tags, types, owners }: Complete) {
  return files.id.map((id, at) => ({
    id,
    name: files.name[at],
    size: files.size[at],
    mime_type: types[files.type[at]!],
    owner_id: owners[files.owner[at]!] ?? null,
    visibility: ["public", "protected", "private"][files.access[at]!],
    archive: files.archive[at] === 1 ? "tar.gz" : null,
    created_at: new Date(files.created[at]!).toISOString(),
    updated_at: new Date(files.updated[at]!).toISOString(),
    tags: files.tags[at]!.map((tag) => tags[tag]),
    stored_image: files.version[at]
      ? {
          width: files.width[at],
          height: files.height[at],
          version: files.version[at],
        }
      : null,
    color:
      files.color[at] === -1
        ? null
        : `#${files.color[at]!.toString(16).padStart(6, "0")}`,
    duration: files.duration[at] === -1 ? null : files.duration[at]! / 1000,
  }));
}

describe("the whole library in one answer", { concurrency: false }, () => {
  let directory: string;
  let service: FileService;
  let client: Client;
  const keys: Record<string, string> = {};
  const people: Record<string, string> = {};

  const ask = (viewer: string, query = "", headers = {}) =>
    getLibrary(
      new Request(`https://files.example.test/api/library${query}`, {
        headers: { authorization: `Bearer ${keys[viewer]}`, ...headers },
      }),
    );

  const library = async (viewer: string, query = "") => {
    const response = await ask(viewer, query);
    assert.equal(response.status, 200);
    return (await response.json()) as Complete;
  };

  const add = (
    id: string,
    options: {
      owner?: string;
      visibility?: Visibility;
      tags?: string[];
      second?: number;
      mimeType?: string;
      archive?: "tar.gz";
    } = {},
  ) => {
    const at = new Date(Date.UTC(2026, 0, 1, 0, 0, options.second ?? 0, 7));
    return service.repository.insert(
      {
        id,
        name: `${id} “é” 日本.png`,
        size: 10_000_000_000,
        mimeType: options.mimeType ?? "image/png",
        sha256: "a".repeat(64),
        visibility: options.visibility ?? "public",
        ownerId: options.owner ? people[options.owner]! : null,
        storageKey: id,
        archive: options.archive ?? null,
        createdAt: at.toISOString(),
        updatedAt: at.toISOString(),
      },
      options.tags ?? [],
    );
  };

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "fs-library-test-"));
    service = await FileService.create({
      token: TOKEN,
      databaseUrl: `file:${path.join(directory, "files.db")}`,
      storageDir: path.join(directory, "objects"),
      publicUrl: "https://files.example.test",
      maxUploadBytes: 1024,
      minFreeBytes: 0,
    });
    setFileServiceForTests(service);
    client = (service.repository as unknown as { client: Client }).client;
    keys.legacy = TOKEN;
    for (const [name, role] of [
      ["ada", "admin"],
      ["sam", "member"],
      ["kim", "member"],
    ] as const) {
      const user = await service.auth.createUser({
        username: name,
        password: `${name} has a long fixture password`,
        role,
      });
      people[name] = user.id;
      keys[name] = (await service.auth.createApiKey(user.id, "test")).secret;
    }
    await add("Sams001", { owner: "sam", tags: ["work", "Alpha"], second: 5 });
    await add("Sams002", { owner: "sam", visibility: "private", second: 9 });
    await add("Kims001", {
      owner: "kim",
      visibility: "private",
      tags: ["only-kim"],
      second: 8,
    });
    await add("Kims002", { owner: "kim", visibility: "protected", second: 7 });
    // Uploaded in the same moment, so the id decides.
    await add("Tied00B", { tags: ["Work"], second: 3 });
    await add("Tied00A", { mimeType: "video/mp4", second: 3 });
    await add("Tied00C", { mimeType: "application/gzip", archive: "tar.gz" });
    await add("Hidden1", { visibility: "private", second: 2 });
    await service.repository.saveMedia([
      { fileId: "Tied00A", duration: { ms: 5_520 } },
      { fileId: "Sams001", color: { value: 0x00ff07, from: "any" } },
    ]);
    await client.execute({
      sql: `INSERT INTO image_derivatives
        (file_id, revision, profile, storage_key, size, sha256, width, height, created_at)
        VALUES ('Sams001', ?, 'standard', ?, 1, ?, 1920, 1080, '2026-01-01T00:00:00.000Z')`,
      args: [
        DERIVATIVE_REVISION,
        `.image-derivatives/Sams001/${DERIVATIVE_REVISION}/30444887-8b45-4093-ad34-5ab9d8ee0210/standard.webp`,
        "b".repeat(64),
      ],
    });
  });

  after(async () => {
    setFileServiceForTests(null);
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("holds what the list holds, for everyone and in the same order", async () => {
    for (const [viewer, query, ids] of [
      ["ada", "", 8],
      ["ada", "?owner=me", 0],
      ["legacy", "", 8],
      ["sam", "", 6],
      ["sam", "?owner=me", 2],
      ["kim", "", 6],
      ["kim", "?owner=me", 2],
    ] as const) {
      const packed = await library(viewer, query);
      const listed = await listFiles(
        new Request(`https://files.example.test/api/files${query}`, {
          headers: { authorization: `Bearer ${keys[viewer]}` },
        }),
      );
      const { items } = (await listed.json()) as { items: FileMetadata[] };
      const label = `${viewer}${query}`;
      assert.equal(items.length, ids, label);
      const expected = items.map(
        ({ sha256: _sha, preview_url: _page, raw_url: _raw, ...rest }) => rest,
      );
      assert.deepEqual(unpack(packed), expected, label);
      // Names and people a viewer can't see are not given away beside it.
      const { tags, owners } = packed;
      assert.equal(
        tags.includes("only-kim"),
        viewer !== "sam" && !(viewer === "ada" && query !== ""),
        label,
      );
      assert.ok(new Set(tags).size === tags.length && owners.length <= 2);
    }
    const picture = unpack(await library("sam", "?owner=me")).at(1);
    assert.deepEqual(picture?.stored_image, {
      width: 1920,
      height: 1080,
      version: "30444887",
    });
    assert.equal(picture?.color, "#00ff07");
  });

  it("is one tag however it was typed", async () => {
    const { tags, files } = await library("ada");
    assert.deepEqual(tags, ["only-kim", "Alpha", "work"]);
    assert.deepEqual(files.tags[files.id.indexOf("Tied00B")], [2]);
    // A single record would otherwise make a second tag of it in the page.
    assert.deepEqual((await service.get("Tied00B"))?.tags, ["work"]);
    const added = await add("Tied00D", { tags: ["ALPHA", "Brand-new"] });
    assert.deepEqual(added.tags, ["Alpha", "Brand-new"]);
    await service.delete("Tied00D");
  });

  it("asks for a credential and a known owner", async () => {
    const anonymous = await getLibrary(
      new Request("https://files.example.test/api/library"),
    );
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.headers.get("cache-control"), "no-store");
    assert.equal((await ask("sam", "?owner=ada")).status, 400);
    assert.equal((await ask("legacy", "?owner=me")).status, 400);
  });

  it("is sent again only after something in it changed", async () => {
    const first = await ask("sam");
    const etag = first.headers.get("etag")!;
    assert.match(etag, /^"[^"]+"$/u);
    assert.equal(first.headers.get("cache-control"), "private, no-cache");
    // A script can ask for what is kept as it is, so it goes by who asks.
    assert.equal(first.headers.get("vary"), "Cookie");
    assert.equal(
      first.headers.get("content-type"),
      "application/json; charset=utf-8",
    );
    const held = { "if-none-match": etag };
    const same = await ask("sam", "", held);
    assert.equal(same.status, 304);
    assert.equal(await same.text(), "");
    assert.equal(same.headers.get("etag"), etag);
    assert.equal(same.headers.get("cache-control"), "private, no-cache");
    assert.equal(same.headers.get("vary"), "Cookie");
    assert.equal(
      (await ask("ada", "", held)).status,
      200,
      "not someone else's",
    );
    assert.equal((await ask("sam", "?owner=me", held)).status, 200);

    // The preview worker is another process with a connection of its own.
    const worker = await FileRepository.create(service.config.databaseUrl);
    try {
      await worker.recordWorkerHealth("worker", { ready: true });
      assert.equal((await ask("sam", "", held)).status, 304);
      await worker.saveMedia([
        { fileId: "Tied00B", color: { value: 0xffffff, from: "any" } },
      ]);
      const next = await ask("sam", "", held);
      assert.equal(next.status, 200);
      const colored = unpack((await next.json()) as Complete);
      assert.equal(
        colored.find((file) => file.id === "Tied00B")?.color,
        "#ffffff",
      );
    } finally {
      await worker.close();
    }

    const count = async (viewer: string) =>
      (await library(viewer)).files.id.length;
    assert.equal(await count("sam"), 6);
    await service.repository.update("Kims002", { visibility: "private" });
    assert.equal(await count("sam"), 5, "taken back at once");
    assert.equal(await count("kim"), 6);
    await service.repository.delete("Tied00B");
    assert.equal(await count("sam"), 4);
    await service.repository.update("Sams001", {
      tags: { operation: "set", values: ["fresh"] },
    });
    assert.deepEqual((await library("sam")).tags, ["fresh"]);
  });

  it("says so instead when there are too many files", async () => {
    const { files } = await library("ada");
    const missing = LIBRARY_MAX_FILES - files.id.length;
    const insert = (from: number, to: number) =>
      client.execute({
        sql: `WITH RECURSIVE n(i) AS (SELECT ? UNION ALL SELECT i + 1 FROM n WHERE i < ?)
          INSERT INTO files (id, name, size, mime_type, sha256, visibility, owner_id, storage_key, archive, created_at, updated_at)
          SELECT printf('X%06d', i), 'many.txt', 1, 'text/plain', ?, 'private', NULL,
            printf('X%06d', i), NULL, '2025-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z' FROM n`,
        args: [from, to, "c".repeat(64)],
      });
    await insert(1, missing);
    assert.equal((await library("ada")).files.id.length, LIBRARY_MAX_FILES);
    await insert(missing + 1, missing + 1);
    const over = await ask("ada");
    assert.deepEqual(await over.json(), { v: 1, complete: false });
    const again = await ask("ada", "", {
      "if-none-match": over.headers.get("etag")!,
    });
    assert.equal(again.status, 304);
    // Counted by what each person may list, not by what there is.
    assert.equal((await library("sam")).files.id.length, 4);
  });
});
