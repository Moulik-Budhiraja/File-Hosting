import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { crc32 } from "node:zlib";

import type { Client } from "@libsql/client";
import sharp from "sharp";

import {
  GET as getStored,
  HEAD as headStored,
} from "../../app/raw/[id]/[profile]/route";
import {
  GET as getOriginal,
  HEAD as headOriginal,
} from "../../app/raw/[id]/route";
import { processNextDerivativeJob } from "./image-derivative-worker";
import { FileService } from "./service";
import { setFileServiceForTests } from "./singleton";
import type { Visibility } from "./types";

const TOKEN = "fixture-token-with-sufficient-entropy";
const KEPT = "private, max-age=31536000, immutable";

/** What moves is announced right after the header. */
function moving(still: Buffer): Buffer {
  const chunk = Buffer.concat([Buffer.from("acTL"), Buffer.alloc(8)]);
  const [length, checksum] = [Buffer.alloc(4), Buffer.alloc(4)];
  length.writeUInt32BE(8);
  checksum.writeUInt32BE(crc32(chunk));
  const parts = [still.subarray(0, 33), length, chunk, checksum];
  return Buffer.concat([...parts, still.subarray(33)]);
}

describe("pictures a browser may keep", { concurrency: false }, () => {
  let directory: string;
  let service: FileService;
  let still: Buffer;
  const cookies: Record<string, string> = {};
  const people: Record<string, string> = {};

  const upload = async (
    visibility: Visibility,
    { source = still, type = "image/png", owner = "sam" } = {},
  ) => {
    const { id } = await service.upload(
      (async function* () {
        yield source;
      })(),
      {
        ...{ name: "a.png", tags: [], archive: null, mimeType: type },
        ...{ visibility, ownerId: people[owner] },
      },
    );
    while (await processNextDerivativeJob(service, "worker")) {
      // Make its stored copies.
    }
    const media = await service.repository.mediaForIds([id]);
    return { id, version: media.get(id)?.storedImage?.version ?? "" };
  };

  const ask = (
    target: string,
    headers: Record<string, string> = {},
    method: "GET" | "HEAD" = "GET",
  ) => {
    const url = new URL(target, "https://files.example.test/raw/");
    const [, , id, profile] = url.pathname.split("/") as string[];
    const request = new Request(url, { method, headers });
    if (profile) {
      const context = { params: Promise.resolve({ id: id!, profile }) };
      return (method === "HEAD" ? headStored : getStored)(request, context);
    }
    const context = { params: Promise.resolve({ id: id! }) };
    return (method === "HEAD" ? headOriginal : getOriginal)(request, context);
  };

  const caching = async (...args: Parameters<typeof ask>) => {
    const response = await ask(...args);
    await response.arrayBuffer();
    const cacheControl = response.headers.get("cache-control");
    // Whoever has other cookies has to ask again, in browsers that never
    // forget too.
    assert.equal(
      response.headers.get("vary"),
      cacheControl === KEPT ? "Cookie" : null,
    );
    return [response.status, cacheControl];
  };

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "fs-kept-test-"));
    service = await FileService.create({
      token: TOKEN,
      databaseUrl: `file:${path.join(directory, "files.db")}`,
      storageDir: path.join(directory, "objects"),
      publicUrl: "https://files.example.test",
      maxUploadBytes: 1024 * 1024,
      minFreeBytes: 0,
    });
    setFileServiceForTests(service);
    for (const name of ["sam", "kim"]) {
      const user = await service.auth.createUser({
        username: name,
        password: `${name} has a long fixture password`,
        role: "member",
      });
      people[name] = user.id;
      const { token } = await service.auth.createSession(user.id);
      cookies[name] = `__Host-fs_session=${token}`;
    }
    still = await sharp({
      create: { width: 400, height: 300, channels: 3, background: "teal" },
    })
      .png()
      .toBuffer();
  });

  after(async () => {
    setFileServiceForTests(null);
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("are the ones a signed-in person asks for by version", async () => {
    const sam = { cookie: cookies.sam! };
    for (const visibility of ["public", "protected", "private"] as const) {
      const { id, version } = await upload(visibility);
      for (const address of [id, `${id}/thumbnail`, `${id}/standard`])
        for (const method of ["GET", "HEAD"] as const) {
          const label = `${method} ${visibility} ${address}`;
          const kept = await caching(`${address}?v=${version}`, sam, method);
          assert.deepEqual(kept, [200, KEPT], label);
          for (const query of ["", "?v=", "?v=00000000", `?w=${version}`])
            assert.deepEqual(
              await caching(`${address}${query}`, sam, method),
              [200, "no-store"],
              `${label}${query}`,
            );
        }
    }
  });

  it("are not kept for anyone else", async () => {
    const files = {
      public: await upload("public"),
      private: await upload("private"),
    };
    const { secret } = await service.auth.createApiKey(people.sam!, "test");
    for (const [label, headers, privateStatus] of [
      ["signed out", {}, 404],
      ["another member", { cookie: cookies.kim! }, 404],
      ["an API key", { authorization: `Bearer ${secret}` }, 200],
      ["the service token", { authorization: `Bearer ${TOKEN}` }, 200],
      [
        "an API key beside a session",
        { authorization: `Bearer ${secret}`, cookie: cookies.sam! },
        200,
      ],
      ["an ended session", { cookie: "__Host-fs_session=ended" }, 404],
    ] as const)
      for (const profile of ["", "/thumbnail"]) {
        const { public: shared, private: own } = files;
        assert.deepEqual(
          await caching(`${shared.id}${profile}?v=${shared.version}`, headers),
          [200, label === "another member" ? KEPT : "no-store"],
          `${label}, public${profile}`,
        );
        assert.deepEqual(
          await caching(`${own.id}${profile}?v=${own.version}`, headers),
          [privateStatus, "no-store"],
          `${label}, private${profile}`,
        );
      }
  });

  it("can be asked for in parts, and confirmed as unchanged", async () => {
    const { id, version } = await upload("private");
    const headers = { cookie: cookies.sam! };
    for (const address of [`${id}?v=${version}`, `${id}/small?v=${version}`]) {
      const whole = await ask(address, headers);
      const bytes = Buffer.from(await whole.arrayBuffer());
      const part = await ask(address, { ...headers, range: "bytes=5-24" });
      assert.equal(part.status, 206);
      assert.equal(part.headers.get("cache-control"), KEPT);
      assert.equal(
        part.headers.get("content-range"),
        `bytes 5-24/${bytes.length}`,
      );
      assert.deepEqual(
        Buffer.from(await part.arrayBuffer()),
        bytes.subarray(5, 25),
      );
      const past = { ...headers, range: `bytes=${bytes.length}-` };
      assert.deepEqual(await caching(address, past), [416, "no-store"]);
    }
    for (const name of [id, `${id}/small`]) {
      const address = `${name}?v=${version}`;
      const etag = (await ask(address, headers)).headers.get("etag")!;
      const held = { "if-none-match": etag };
      assert.match(etag, /^"sha256-[0-9a-f]{64}"$/u);
      for (const method of ["GET", "HEAD"] as const)
        assert.deepEqual(
          await caching(address, { ...headers, ...held }, method),
          [304, KEPT],
        );
      const unchanged = await ask(address, { ...headers, ...held });
      assert.equal(unchanged.headers.get("etag"), etag);
      assert.equal((await unchanged.arrayBuffer()).byteLength, 0);
      assert.deepEqual(
        await caching(address, { ...headers, "if-none-match": '"other"' }),
        [200, KEPT],
      );
      assert.deepEqual(await caching(name, { ...headers, ...held }), [
        304,
        "no-store",
      ]);
      // Knowing what it was is no reason to say that it is still there.
      for (const cookie of ["", cookies.kim!])
        assert.deepEqual(await caching(address, { ...held, cookie }), [
          404,
          "no-store",
        ]);
    }
    const address = `${id}/small?v=${version}`;
    assert.deepEqual(
      await caching(address, { ...headers, "if-match": '"other"' }),
      [412, "no-store"],
    );
    assert.deepEqual(await caching(`${id}/enormous?v=${version}`, headers), [
      404,
      "no-store",
    ]);
  });

  it("have a new address once the copies are made again", async () => {
    const { id, version } = await upload("private");
    const headers = { cookie: cookies.sam! };
    const { client } = service.repository as unknown as { client: Client };
    await client.execute({
      sql: "UPDATE image_derivative_jobs SET status = 'pending' WHERE file_id = ?",
      args: [id],
    });
    assert.equal(await processNextDerivativeJob(service, "worker"), true);
    const media = await service.repository.mediaForIds([id]);
    const next = media.get(id)!.storedImage!.version;
    assert.notEqual(next, version);
    for (const profile of ["", "/small"]) {
      const old = await caching(`${id}${profile}?v=${version}`, headers);
      assert.deepEqual(old, [200, "no-store"]);
      const now = await caching(`${id}${profile}?v=${next}`, headers);
      assert.deepEqual(now, [200, KEPT]);
    }
  });

  it("keep their version on the way to a moving original", async () => {
    const headers = { cookie: cookies.sam! };
    const { id, version } = await upload("private", { source: moving(still) });
    const sent = await ask(`${id}/standard?v=${version}`, headers);
    assert.equal(sent.status, 302);
    assert.equal(sent.headers.get("cache-control"), "no-store");
    const location = sent.headers.get("location")!;
    assert.equal(location, `/raw/${id}?v=${version}`);
    assert.deepEqual(await caching(location, headers), [200, KEPT]);
    const odd = await ask(`${id}/standard?v=${encodeURIComponent("a&b=c#d")}`, {
      cookie: cookies.sam!,
    });
    assert.equal(odd.headers.get("location"), `/raw/${id}?v=a%26b%3Dc%23d`);
    const plain = await ask(`${id}/standard`, headers);
    assert.equal(plain.headers.get("location"), `/raw/${id}`);
  });

  it("don't include files without a stored copy", async () => {
    const { id, version } = await upload("public", {
      source: Buffer.from("words"),
      type: "text/plain",
    });
    assert.equal(version, "");
    for (const query of ["?v=", "?v=undefined", "?v=null"])
      assert.deepEqual(
        await caching(`${id}${query}`, { cookie: cookies.sam! }),
        [200, "no-store"],
      );
  });
});
