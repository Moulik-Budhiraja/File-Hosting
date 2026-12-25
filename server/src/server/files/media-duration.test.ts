import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import ffmpegPath from "ffmpeg-static";

import { readDurationMs } from "./media-duration";

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(body.length + 8, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, body]);
}

function movieHeader(scale: number, units: bigint, long = false): Buffer {
  const body = Buffer.alloc(100);
  if (long) {
    body[0] = 1;
    body.writeUInt32BE(scale, 20);
    body.writeBigUInt64BE(units, 24);
  } else {
    body.writeUInt32BE(scale, 12);
    body.writeUInt32BE(Number(units), 16);
  }
  return box("mvhd", body);
}

const START = box("ftyp", Buffer.from("isom\0\0\0\0isom"));
const PICTURE = "testsrc=s=64x36:r=25:d=2.4";
const SOUND = "sine=frequency=440:sample_rate=44100:duration=2.4";

describe("the length a header states", () => {
  let directory: string;
  const recordings = new Map<string, Buffer>();

  const lengthOf = async (bytes: Buffer) => {
    const filename = path.join(directory, "sample");
    await writeFile(filename, bytes);
    const handle = await open(filename, "r");
    try {
      return await readDurationMs(handle);
    } finally {
      await handle.close();
    }
  };

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "fs-duration-test-"));
    const video = ["-f", "lavfi", "-i", PICTURE];
    const x264 = [...video, "-c:v", "libx264", "-pix_fmt", "yuv420p"];
    const sound = ["-f", "lavfi", "-i", SOUND];
    for (const [name, args] of [
      ["header-last.mp4", x264],
      ["header-first.mp4", [...x264, "-movflags", "+faststart"]],
      ["quicktime.mov", x264],
      ["screen.webm", [...video, "-c:v", "libvpx"]],
      ["sound.m4a", [...sound, "-c:a", "aac"]],
      ["sound.wav", sound],
      ["stereo.mp3", [...sound, "-ac", "2", "-metadata", "title=Tagged"]],
      ["mono.mp3", [...sound, "-ac", "1", "-write_id3v2", "0"]],
      ["slow.mp3", [...sound, "-ac", "1", "-ar", "22050"]],
      ["slowest.mp3", [...sound, "-ac", "2", "-ar", "11025"]],
    ] as const) {
      const filename = path.join(directory, name);
      const result = spawnSync(ffmpegPath!, [...args, filename], {
        encoding: "utf8",
        timeout: 20_000,
      });
      assert.equal(result.status, 0, result.stderr);
      recordings.set(name, await readFile(filename));
    }
  });

  after(() => rm(directory, { recursive: true, force: true }));

  it("is read from every kind of recording people send", async () => {
    for (const [name, bytes] of recordings) {
      const length = await lengthOf(bytes);
      assert.ok(length !== null, `${name} has a length`);
      // An MP3 is a whole number of frames, so it runs over a little.
      const spare = name.endsWith(".mp3") ? 250 : 45;
      assert.ok(
        length >= 2_400 - 5 && length <= 2_400 + spare,
        `${name} is ${length} ms`,
      );
    }
  });

  it("doesn't depend on how much recording follows", async () => {
    const file = (length: bigint) =>
      Buffer.concat([START, box("moov", movieHeader(600, length))]);
    assert.equal(await lengthOf(file(3_312n)), 5_520);
    assert.equal(
      await lengthOf(Buffer.concat([file(1n), Buffer.alloc(100_000)])),
      2,
    );
    const long = box("moov", movieHeader(1_000, 7_200_001n, true));
    assert.equal(await lengthOf(Buffer.concat([START, long])), 7_200_001);
  });

  it("is found where a recording written in pieces puts it", async () => {
    const total = (units: number) => {
      const body = Buffer.alloc(8);
      body.writeUInt32BE(units, 4);
      return box("mehd", body);
    };
    const movie = (header: Buffer, ...pieces: Buffer[]) =>
      Buffer.concat([START, box("moov", header, box("mvex", ...pieces))]);
    for (const header of [
      movieHeader(1_000, 0n),
      movieHeader(1_000, 0xffffffffn),
      movieHeader(1_000, 2n ** 64n - 1n, true),
      // Counts what came with it, and not the pieces that follow.
      movieHeader(1_000, 500n),
    ]) {
      assert.equal(await lengthOf(movie(header, total(4_200))), 4_200);
      assert.equal(await lengthOf(movie(header, total(0))), null);
      assert.equal(await lengthOf(movie(header, box("trex"))), null);
    }
    const fine = movieHeader(90_000, 500n);
    assert.equal(await lengthOf(movie(fine, total(0xffffffff))), null);
  });

  it("is not the length of the first piece", async () => {
    const filename = path.join(directory, "pieces.mp4");
    const args = ["-f", "lavfi", "-i", PICTURE, "-pix_fmt", "yuv420p"];
    const result = spawnSync(
      ffmpegPath!,
      [...args, "-g", "15", "-movflags", "frag_keyframe", filename],
      { encoding: "utf8", timeout: 20_000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await lengthOf(await readFile(filename)), null);
  });

  it("is unknown when the header doesn't say or can't be true", async () => {
    const movie = (...parts: Buffer[]) =>
      Buffer.concat([START, box("moov", ...parts)]);
    for (const [label, bytes] of [
      ["nothing", Buffer.alloc(0)],
      ["text", Buffer.from("just some words, not a recording")],
      ["no movie", START],
      ["zero length", movie(movieHeader(1_000, 0n))],
      ["not known", movie(movieHeader(90_000, 0xffffffffn))],
      ["no time scale", movie(movieHeader(0, 500n))],
      ["centuries", movie(movieHeader(1, 4_000_000_000n))],
      ["cut off", movie(movieHeader(1_000, 500n)).subarray(0, 40)],
      [
        "an MP3 that doesn't count its frames",
        Buffer.concat([Buffer.from("fffb9000", "hex"), Buffer.alloc(4_096)]),
      ],
      ["a sound without a format", Buffer.from("RIFF\0\0\0\0WAVEdata\0\0\0\0")],
    ] as const)
      assert.equal(await lengthOf(bytes), null, label);
  });

  it("never fails on a damaged file", async () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed % below;
    };
    const started = performance.now();
    for (const [name, original] of recordings) {
      const movie = original.indexOf("moov");
      for (let round = 0; round < 60; round += 1) {
        const bytes = Buffer.from(original.subarray(0, 20_000));
        for (let damage = 0; damage < 6; damage += 1) {
          const at = random(2) && movie > 0 ? movie + random(150) : random(300);
          if (at < bytes.length) bytes[at] = random(256);
        }
        const length = await lengthOf(
          bytes.subarray(0, round % 3 ? undefined : random(bytes.length)),
        );
        assert.ok(length === null || length > 0, `${name} round ${round}`);
      }
    }
    assert.ok(performance.now() - started < 10_000);
  });
});
