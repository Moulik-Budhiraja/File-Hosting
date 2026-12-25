import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  truncate,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import type { Client } from "@libsql/client";
import ffmpegPath from "ffmpeg-static";
import sharp from "sharp";

import type { FileMetadata } from "@/lib/types";

import { GET as getFile } from "../../app/api/files/[id]/route";
import { GET as listFiles, POST as postFile } from "../../app/api/files/route";
import { averageColor, fillFileMedia } from "./file-media";
import { STILL_SOURCE_MAX_BYTES } from "./image-derivative-contract";
import { processNextDerivativeJob } from "./image-derivative-worker";
import { warmPreviewMediaTools } from "./preview-renderers";
import { FileService } from "./service";
import { setFileServiceForTests } from "./singleton";

const TOKEN = "fixture-token-with-sufficient-entropy";
const headers = { authorization: `Bearer ${TOKEN}` };

const picture = (
  background: string | { r: number; g: number; b: number; alpha: number },
  channels: 3 | 4 = 3,
) =>
  sharp({ create: { width: 40, height: 20, channels, background } })
    .png()
    .toBuffer();

describe("the average colour of a picture", () => {
  it("is the colour people see, on a white page", async () => {
    assert.equal(await averageColor(await picture("#0a64f0")), 0x0a64f0);
    assert.equal(await averageColor(await picture("#000000")), 0);
    const clear = { r: 0, g: 0, b: 0, alpha: 0 };
    assert.equal(await averageColor(await picture(clear, 4)), 0xffffff);
    const half = { r: 0, g: 0, b: 0, alpha: 0.5 };
    const grey = await averageColor(await picture(half, 4));
    assert.ok([0x7f7f7f, 0x808080].includes(grey), grey.toString(16));
    const split = await sharp(await picture("#ff0000"))
      .composite([
        {
          input: await sharp(await picture("#0000ff"))
            .resize(10, 20, { fit: "fill" })
            .toBuffer(),
          left: 0,
          top: 0,
        },
      ])
      .png()
      .toBuffer();
    assert.equal(await averageColor(split), 0xbf0040);
    const shades = await sharp(await picture("#808080"))
      .toColourspace("b-w")
      .png()
      .toBuffer();
    assert.equal(await averageColor(shades), 0x808080);
  });
});

describe("colours and lengths of stored files", { concurrency: false }, () => {
  let directory: string;
  let service: FileService;
  let client: Client;
  let video: Buffer;
  let sound: Buffer;

  const upload = (source: Buffer, name: string, mimeType: string) =>
    service.upload(
      (async function* () {
        yield source;
      })(),
      { name, tags: [], visibility: "private", archive: null, mimeType },
    );

  const record = async (id: string) => {
    const [single, list] = await Promise.all([
      getFile(new Request("https://files.example.test/", { headers }), {
        params: Promise.resolve({ id }),
      }),
      listFiles(new Request("https://files.example.test/", { headers })),
    ]);
    const file = (await single.json()) as FileMetadata;
    const { items } = (await list.json()) as { items: FileMetadata[] };
    const listed = items.find((item) => item.id === id)!;
    const { stored_image, color, duration } = file;
    assert.deepEqual(
      {
        stored_image: listed.stored_image,
        color: listed.color,
        duration: listed.duration,
      },
      { stored_image, color, duration },
      "a list says the same as a single record",
    );
    return { stored_image, color, duration };
  };

  const work = async () => {
    while (await processNextDerivativeJob(service, "worker")) {
      // Make every stored copy that is waiting.
    }
  };

  const forget = () => client.execute("DELETE FROM file_media");

  const remembered = async (id: string) =>
    (
      await client.execute({
        sql: "SELECT * FROM file_media WHERE file_id = ?",
        args: [id],
      })
    ).rows[0];

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "fs-file-media-test-"));
    await warmPreviewMediaTools();
    for (const [name, args] of [
      ["red.mp4", ["color=c=red:s=64x36:d=1.24:r=25", "-pix_fmt", "yuv420p"]],
      ["tone.mp3", ["sine=frequency=440:duration=3"]],
    ] as const) {
      const result = spawnSync(
        ffmpegPath!,
        ["-f", "lavfi", "-i", ...args, path.join(directory, name)],
        { encoding: "utf8", timeout: 10_000 },
      );
      assert.equal(result.status, 0, result.stderr);
    }
    video = await readFile(path.join(directory, "red.mp4"));
    sound = await readFile(path.join(directory, "tone.mp3"));
  });

  beforeEach(async () => {
    service = await FileService.create({
      token: TOKEN,
      databaseUrl: `file:${path.join(directory, "files.db")}`,
      storageDir: path.join(directory, "objects"),
      publicUrl: "https://files.example.test",
      maxUploadBytes: 16 * 1024 * 1024,
      minFreeBytes: 0,
    });
    client = (service.repository as unknown as { client: Client }).client;
    setFileServiceForTests(service);
  });

  afterEach(async () => {
    setFileServiceForTests(null);
    await service.close();
    for (const name of await readdir(directory))
      if (!/^(?:red|tone)\./u.test(name))
        await rm(path.join(directory, name), { recursive: true, force: true });
  });

  after(() => rm(directory, { recursive: true, force: true }));

  it("come with the stored copies", async () => {
    const image = await upload(
      await picture("#0a64f0"),
      "blue.png",
      "image/png",
    );
    const clip = await upload(video, "clip.mp4", "video/mp4");
    assert.deepEqual(await record(image.id), {
      stored_image: null,
      color: null,
      duration: null,
    });
    await work();

    const blue = await record(image.id);
    const stored = await service.getDerivative(image.id, "standard");
    assert.match(blue.stored_image?.version ?? "", /^[0-9a-f]{8}$/u);
    assert.ok(stored?.storageKey.includes(`/${blue.stored_image?.version}`));
    assert.deepEqual(
      [blue.stored_image?.width, blue.stored_image?.height],
      [40, 20],
    );
    // The copies are lossy, so a shade off is as close as it gets.
    assert.match(blue.color ?? "", /^#0[89a-c]6[2-6](?:e[e-f]|f[0-2])$/u);
    assert.equal(blue.duration, null);

    const red = await record(clip.id);
    assert.match(red.color ?? "", /^#f[c-f]0[0-3]0[0-3]$/u);
    assert.equal(red.duration, 1.24);
    assert.equal(await fillFileMedia(service, 10), 0, "nothing left to read");
  });

  it("are measured for a video whose header doesn't say", async () => {
    const filename = path.join(directory, "pieces.mp4");
    const source = ["-f", "lavfi", "-i", "testsrc=s=64x36:r=25:d=2.4"];
    const pieces = ["-g", "15", "-movflags", "frag_keyframe"];
    const result = spawnSync(
      ffmpegPath!,
      [...source, "-pix_fmt", "yuv420p", ...pieces, filename],
      { encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(result.status, 0, result.stderr);
    const { id } = await upload(
      await readFile(filename),
      "pieces.mp4",
      "video/mp4",
    );
    await work();
    assert.equal((await record(id)).duration, 2.4);
    assert.equal(await fillFileMedia(service, 10), 0);
    assert.equal((await record(id)).duration, 2.4);
  });

  it("have a new version when the copies are made again", async () => {
    const { id } = await upload(await picture("teal"), "a.png", "image/png");
    await work();
    const first = await record(id);
    await client.execute("UPDATE image_derivative_jobs SET status = 'pending'");
    await work();
    const second = await record(id);
    assert.notEqual(second.stored_image?.version, first.stored_image?.version);
    assert.deepEqual(
      { ...second, stored_image: null },
      { ...first, stored_image: null },
    );
  });

  it("are filled in for files from before, a few at a time", async () => {
    const files = [];
    for (const [index, color] of ["red", "lime", "blue"].entries())
      files.push(
        await upload(await picture(color), `${index}.png`, "image/png"),
      );
    files.push(await upload(video, "clip.mp4", "video/mp4"));
    await work();
    const before = await Promise.all(files.map(({ id }) => record(id)));
    await forget();
    assert.equal((await record(files[0]!.id)).color, null);

    assert.equal(await fillFileMedia(service, 3), 3);
    assert.equal((await record(files[3]!.id)).duration, 1.24, "newest first");
    assert.equal(await remembered(files[0]!.id), undefined);
    // As after a restart: what is done is stored, and only the rest is read.
    assert.equal(await fillFileMedia(service, 3), 1);
    assert.equal(await fillFileMedia(service, 3), 0);
    assert.deepEqual(
      await Promise.all(files.map(({ id }) => record(id))),
      before,
    );
    const control = await client.execute(
      "SELECT * FROM derivative_backfill_control",
    );
    assert.equal(control.rows.length, 0);
  });

  it("are read again from copies that an older version made", async () => {
    const { id } = await upload(await picture("teal"), "a.png", "image/png");
    await work();
    const { color } = await record(id);
    // It stores copies without knowing about colours.
    await client.execute(
      "UPDATE file_media SET color = NULL, color_from = 'an earlier copy'",
    );
    assert.equal(await fillFileMedia(service, 10), 1);
    assert.equal((await record(id)).color, color);
  });

  it("don't need a picture to have a length", async () => {
    const tone = await upload(sound, "tone.mp3", "audio/mpeg");
    const large = await upload(video, "large.mp4", "video/mp4");
    await truncate(service.storagePath(large), STILL_SOURCE_MAX_BYTES + 1);
    await client.execute({
      sql: "UPDATE files SET size = ? WHERE id = ?",
      args: [STILL_SOURCE_MAX_BYTES + 1, large.id],
    });
    const text = await upload(Buffer.from("words"), "a.txt", "text/plain");
    const broken = await upload(
      Buffer.from("not a recording\0"),
      "broken.webm",
      "video/webm",
    );
    await client.execute("DELETE FROM image_derivative_jobs");
    assert.equal(await fillFileMedia(service, 10), 3);
    const length = (await record(tone.id)).duration!;
    assert.ok(length >= 3 && length < 3.1, `${length}`);
    assert.equal(String(length).split(".")[1]!.length <= 3, true);
    assert.deepEqual(await record(large.id), {
      stored_image: null,
      color: null,
      duration: 1.24,
    });
    assert.equal((await record(broken.id)).duration, null);
    assert.equal(await remembered(text.id), undefined);
    assert.equal(await fillFileMedia(service, 10), 0, "even the broken one");
  });

  it("are given up on after a few tries, and found if the file returns", async () => {
    const lost = await upload(video, "lost.mp4", "video/mp4");
    const back = await upload(video, "back.mp4", "video/mp4");
    await work();
    await forget();
    for (const { id } of [lost, back]) {
      const copies = path.join(directory, "objects", ".image-derivatives", id);
      await rename(copies, `${copies}-away`);
      await rename(
        path.join(directory, "objects", id),
        path.join(directory, "objects", `${id}-away`),
      );
    }
    let now = new Date();
    const later = () => (now = new Date(now.getTime() + 11 * 60_000));
    assert.equal(await fillFileMedia(service, 10, now), 2);
    assert.equal(await fillFileMedia(service, 10, now), 0, "not at once");
    assert.equal(await fillFileMedia(service, 10, later()), 2);

    const copies = path.join(
      ...[directory, "objects", ".image-derivatives", back.id],
    );
    await rename(`${copies}-away`, copies);
    await rename(
      path.join(directory, "objects", `${back.id}-away`),
      path.join(directory, "objects", back.id),
    );
    assert.equal(await fillFileMedia(service, 10, later()), 2);
    assert.equal((await record(back.id)).duration, 1.24);
    assert.match((await record(back.id)).color ?? "", /^#f/u);

    assert.equal(await fillFileMedia(service, 10, later()), 1);
    assert.equal(await fillFileMedia(service, 10, later()), 1);
    for (let hour = 0; hour < 5; hour += 1)
      assert.equal(await fillFileMedia(service, 10, later()), 0, "for good");
    const { color, duration } = await record(lost.id);
    assert.deepEqual({ color, duration }, { color: null, duration: null });
  });

  it("go with the file, even if it goes while being read", async () => {
    const file = await upload(video, "clip.mp4", "video/mp4");
    const kept = await upload(video, "kept.mp4", "video/mp4");
    await work();
    await forget();
    const list = service.repository.listUnreadMedia.bind(service.repository);
    service.repository.listUnreadMedia = async (...args) => {
      const found = await list(...args);
      await service.delete(file.id);
      return found;
    };
    assert.equal(await fillFileMedia(service, 10), 2);
    assert.equal(await remembered(file.id), undefined);
    assert.equal((await record(kept.id)).duration, 1.24);
    await service.delete(kept.id);
    assert.equal(await remembered(kept.id), undefined);
  });

  it("never hold up the stored copies", async () => {
    // Sharp can't read this, and the job stores what the encoder returns.
    const entry = path.join(directory, "encoder.cjs");
    await writeFile(
      entry,
      `const output={bytes:Buffer.from("no picture").toString("base64"),width:1,height:1};process.stdout.write(JSON.stringify({thumbnail:output,small:output,standard:output}));`,
    );
    const { id } = await upload(await picture("teal"), "a.png", "image/png");
    await processNextDerivativeJob(service, "worker", { workerEntry: entry });
    assert.equal(
      (await service.repository.getDerivativeJob(id))?.status,
      "complete",
    );
    assert.equal((await record(id)).color, null);
    assert.ok((await record(id)).stored_image);
  });

  it("are read by the worker once it has nothing else to do", async () => {
    const old = await upload(video, "old.mp4", "video/mp4");
    await work();
    const before = await record(old.id);
    await forget();
    const fresh = await upload(await picture("teal"), "new.png", "image/png");
    const tone = await upload(sound, "tone.mp3", "audio/mpeg");
    const worker = spawn(
      process.execPath,
      ["--import", "tsx", "scripts/image-derivative-worker.ts"],
      {
        env: {
          ...process.env,
          NODE_OPTIONS: "--import tsx",
          FS_TOKEN: TOKEN,
          FS_PUBLIC_URL: service.config.publicUrl,
          FS_STORAGE_DIR: service.config.storageDir,
          DATABASE_URL: service.config.databaseUrl,
        },
        stdio: "inherit",
      },
    );
    try {
      const deadline = Date.now() + 40_000;
      while (!(await remembered(old.id)) || !(await remembered(tone.id))) {
        assert.ok(Date.now() < deadline, "the worker never got to it");
        assert.equal(worker.exitCode, null);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.ok(
        await service.getDerivative(fresh.id, "thumbnail"),
        "a new upload comes first",
      );
      assert.deepEqual(await record(old.id), before);
      assert.ok((await record(tone.id)).duration);
      assert.equal(await service.repository.hasHealthyWorker(), true);
    } finally {
      worker.kill("SIGTERM");
      if (worker.exitCode === null) await once(worker, "exit");
    }
    assert.equal(worker.exitCode, 0);
  });

  it("are not claimed by the answer to an upload", async () => {
    const response = await postFile(
      new Request("https://files.example.test/api/files?name=a.png", {
        method: "POST",
        headers: { ...headers, "content-type": "image/png" },
        body: new Uint8Array(await picture("teal")),
      }),
    );
    assert.equal(response.status, 201);
    const answer = (await response.json()) as FileMetadata;
    assert.ok(!("color" in answer) && !("stored_image" in answer));
  });
});
