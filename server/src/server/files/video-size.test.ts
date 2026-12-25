import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import { readVideoSize } from "./video-size";

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(body.length + 8, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, body]);
}

function track(width: number, height: number): Buffer {
  const header = Buffer.alloc(84);
  header.writeInt32BE(65_536, 40);
  header.writeUInt32BE(width * 65_536, 76);
  header.writeUInt32BE(height * 65_536, 80);
  return box("trak", box("tkhd", header));
}

const empty = (type: string, count: number) =>
  Buffer.concat(Array.from({ length: count }, () => box(type)));

describe("video size", () => {
  let directory: string;
  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "fs-video-size-"));
  });
  after(() => rm(directory, { recursive: true, force: true }));

  const sizeOf = async (...parts: Buffer[]) => {
    const filename = path.join(directory, "clip.mp4");
    await writeFile(filename, Buffer.concat(parts));
    return readVideoSize(filename);
  };
  const size = { width: 1920, height: 1080 };

  it("doesn't mind thousands of pieces after what it needs", async () => {
    const picture = track(1920, 1080);
    const pieces = empty("moof", 5_000);
    assert.deepEqual(await sizeOf(box("moov", picture), pieces), size);
    assert.deepEqual(
      await sizeOf(box("moov", track(0, 0), picture, pieces)),
      size,
    );
  });

  it("gives up on a file made to keep it reading", async () => {
    const silent = box("trak", empty("free", 400));
    const tracks = Array.from({ length: 400 }, () => silent);
    const started = performance.now();
    assert.equal(await sizeOf(box("moov", ...tracks, track(1920, 1080))), null);
    assert.ok(performance.now() - started < 1_000);
    assert.equal(await sizeOf(empty("free", 600), box("moov")), null);
  });
});
