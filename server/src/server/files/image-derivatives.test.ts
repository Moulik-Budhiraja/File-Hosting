import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { crc32 } from "node:zlib";

import type { Client } from "@libsql/client";
import ffmpegPath from "ffmpeg-static";
import { PDFDocument, rgb } from "pdf-lib";
import sharp from "sharp";

import { STILL_SOURCE_MAX_BYTES } from "./image-derivative-contract";
import {
  DERIVATIVE_PROFILES,
  DERIVATIVE_REVISION,
  generateImageDerivatives,
} from "./image-derivatives";
import { FileService } from "./service";
import { FileRepository } from "./database";
import { generateDerivativesInChild } from "./image-derivative-child";
import { nativeAdmissionState, withNativeAdmission } from "./native-admission";
import {
  derivePreview,
  isPreviewSourceUnavailable,
  warmPreviewMediaTools,
} from "./preview-renderers";
import { runKillableProcess } from "./process-tree";
import { processNextUnfurlArtifactJob } from "./unfurl-artifact-worker";
import { processNextDerivativeJob } from "./image-derivative-worker";
import { removeImageDerivatives } from "./image-derivative-storage";
import {
  GET as getDerivativeRoute,
  HEAD as headDerivativeRoute,
} from "../../app/raw/[id]/[profile]/route";
import { setFileServiceForTests } from "./singleton";

async function* bytes(value: Buffer): AsyncGenerator<Uint8Array> {
  yield value;
}

describe("stored image derivative profiles", () => {
  it("keeps 768 in the centralized profile contract and rejects stale 750 derivative copy", async () => {
    assert.equal(DERIVATIVE_PROFILES.small.maxWidth, 768);
    const sources = await Promise.all([
      readFile(new URL("./image-derivatives.ts", import.meta.url), "utf8"),
      readFile(new URL("../../../../README.md", import.meta.url), "utf8"),
    ]);
    assert.doesNotMatch(
      sources.join("\n"),
      /(?:small|max(?:imum)? width)[^\n]{0,40}\b750\b/iu,
    );
  });

  it("keeps stored route profile imports encoder-free", async () => {
    const route = await readFile(
      new URL("../../app/raw/[id]/[profile]/route.ts", import.meta.url),
      "utf8",
    );
    assert.match(route, /image-derivative-contract/u);
    assert.doesNotMatch(
      route,
      /from\s+["']@\/server\/files\/image-derivatives["']/u,
    );
  });

  it("generates versioned static WebP profiles with bounded dimensions and no upscaling", async () => {
    const source = await sharp({
      create: {
        width: 1200,
        height: 800,
        channels: 3,
        background: { r: 25, g: 90, b: 160 },
      },
    })
      .jpeg()
      .toBuffer();

    const generated = await generateImageDerivatives(source);

    assert.equal(DERIVATIVE_REVISION, "image-derivatives-v1");
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(DERIVATIVE_PROFILES).map(([name, profile]) => [
          name,
          [profile.maxWidth, profile.quality, profile.maxBytes],
        ]),
      ),
      {
        thumbnail: [320, 78, 256 * 1024],
        small: [768, 82, 1024 * 1024],
        standard: [1920, 88, 2 * 1024 * 1024],
      },
    );
    for (const [name, output] of Object.entries(generated)) {
      const metadata = await sharp(output.bytes).metadata();
      assert.equal(metadata.format, "webp", name);
      assert.ok(
        metadata.width! <=
          DERIVATIVE_PROFILES[name as keyof typeof DERIVATIVE_PROFILES]
            .maxWidth,
      );
      assert.ok(Math.abs(metadata.width! / metadata.height! - 1.5) < 0.01);
      assert.ok(
        output.bytes.length <=
          DERIVATIVE_PROFILES[name as keyof typeof DERIVATIVE_PROFILES]
            .maxBytes,
      );
      assert.equal(metadata.exif, undefined);
      assert.equal(metadata.icc, undefined);
    }
  });

  it("auto-orients, strips metadata, and never enlarges tiny images", async () => {
    const oriented = await sharp({
      create: {
        width: 40,
        height: 20,
        channels: 3,
        background: "red",
      },
    })
      .withMetadata({
        orientation: 6,
        exif: { IFD0: { Copyright: "private fixture" } },
      })
      .jpeg()
      .toBuffer();

    const generated = await generateImageDerivatives(oriented);
    for (const output of Object.values(generated)) {
      const metadata = await sharp(output.bytes).metadata();
      assert.equal(metadata.width, 20);
      assert.equal(metadata.height, 40);
      assert.equal(metadata.pages ?? 1, 1);
      assert.equal(
        output.bytes.includes(Buffer.from("private fixture")),
        false,
      );
    }
  });

  it("uses the first frame of a real two-frame animation", async () => {
    const first = await sharp({
      create: { width: 2, height: 1, channels: 4, background: "red" },
    })
      .gif()
      .toBuffer();
    const second = await sharp({
      create: { width: 2, height: 1, channels: 4, background: "blue" },
    })
      .gif()
      .toBuffer();
    const animated = Buffer.concat([
      first.subarray(0, first.length - 1),
      second.subarray(19, second.length - 1),
      Buffer.from([0x3b]),
    ]);
    const generated = await generateImageDerivatives(animated);
    for (const output of Object.values(generated)) {
      const metadata = await sharp(output.bytes).metadata();
      const decoded = await sharp(output.bytes).ensureAlpha().raw().toBuffer();
      assert.equal(metadata.pages ?? 1, 1);
      assert.ok(decoded[0]! > decoded[2]!, "first red frame wins");
    }
    assert.equal(
      createHash("sha256").update(animated).digest("hex").length,
      64,
    );
  });

  it("enforces the standard hard cap on deterministic noisy input", async () => {
    const width = 2400;
    const height = 1600;
    const pixels = Buffer.allocUnsafe(width * height * 3);
    for (let index = 0; index < pixels.length; index += 1) {
      pixels[index] = (index * 73 + (index >>> 7) * 29) & 0xff;
    }
    const source = await sharp(pixels, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 1 })
      .toBuffer();
    const standard = (await generateImageDerivatives(source)).standard;
    const metadata = await sharp(standard.bytes).metadata();
    assert.ok(standard.bytes.length <= 2 * 1024 * 1024);
    assert.ok(metadata.width! <= 1920);
    assert.ok(metadata.height! <= 1600);
  });

  it("rejects unsupported, malformed, oversized, and decoded-pixel-bomb inputs without unbounded fallback", async () => {
    await assert.rejects(
      () => generateImageDerivatives(Buffer.from("<svg/>")),
      /unsupported|decode/i,
    );
    await assert.rejects(
      () => generateImageDerivatives(Buffer.from("not an image")),
      /unsupported|decode/i,
    );
    await assert.rejects(
      () => generateImageDerivatives(Buffer.alloc(64), { inputBytes: 63 }),
      /input.*limit/i,
    );
    const wide = await sharp({
      create: { width: 2000, height: 2, channels: 3, background: "white" },
    })
      .png()
      .toBuffer();
    await assert.rejects(
      () => generateImageDerivatives(wide, { maxDimension: 1000 }),
      /dimension.*limit/i,
    );
  });

  it("kills the complete native process group at the admitted-job deadline", async () => {
    const fixtureDir = await mkdtemp(
      path.join(os.tmpdir(), "derivative-deadline-"),
    );
    try {
      const childScript = path.join(fixtureDir, "stall.cjs");
      const pidFile = path.join(fixtureDir, "descendant.pid");
      await writeFile(
        childScript,
        `const {spawn}=require("node:child_process");const fs=require("node:fs");const child=spawn(process.execPath,["-e","process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:"ignore"});fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));setInterval(()=>{},1000);`,
      );
      await assert.rejects(
        () =>
          generateDerivativesInChild(
            childScript,
            path.join(fixtureDir, "unused"),
            Date.now() + 200,
          ),
        /deadline/u,
      );
      const descendantPid = Number(await readFile(pidFile, "utf8"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.throws(
        () => process.kill(descendantPid, 0),
        /ESRCH|no such process/i,
      );
    } finally {
      await rm(fixtureDir, { recursive: true, force: true });
    }
  });

  it("reaps a stubborn descendant when the native launcher exits early", async () => {
    const fixtureDir = await mkdtemp(
      path.join(os.tmpdir(), "derivative-early-exit-"),
    );
    const childScript = path.join(fixtureDir, "early-exit.cjs");
    const pidFile = path.join(fixtureDir, "descendant.pid");
    let descendantPid = 0;
    try {
      await writeFile(
        childScript,
        `const {spawn}=require("node:child_process");const fs=require("node:fs");const child=spawn(process.execPath,["-e","process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:"ignore",detached:false});child.unref();fs.writeFileSync(${JSON.stringify(pidFile)},String(child.pid));`,
      );
      await assert.rejects(
        () =>
          generateDerivativesInChild(
            childScript,
            path.join(fixtureDir, "unused"),
            Date.now() + 10_000,
          ),
        /invalid output/u,
      );
      descendantPid = Number(await readFile(pidFile, "utf8"));
      assert.throws(
        () => process.kill(descendantPid, 0),
        /ESRCH|no such process/i,
      );
    } finally {
      if (descendantPid > 0)
        try {
          process.kill(descendantPid, "SIGKILL");
        } catch {}
      await rm(fixtureDir, { recursive: true, force: true });
    }
  });
});

describe("durable derivative upload boundary", { concurrency: false }, () => {
  let directory: string;
  let service: FileService;

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "fs-derivatives-test-"));
    service = await FileService.create({
      token: "fixture-token-with-sufficient-entropy",
      databaseUrl: `file:${path.join(directory, "files.db")}`,
      storageDir: path.join(directory, "objects"),
      publicUrl: "https://files.example.test",
      maxUploadBytes: 16 * 1024 * 1024,
      minFreeBytes: 0,
    });
  });

  after(async () => {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("atomically enqueues eligible originals without decoding or generating during upload", async () => {
    const source = await sharp({
      create: { width: 16, height: 8, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();
    let called = false;
    const internal = service as unknown as {
      generateDerivatives?: () => never;
    };
    internal.generateDerivatives = () => {
      called = true;
      throw new Error("request path invoked image generation");
    };

    const started = performance.now();
    const uploaded = await service.upload(bytes(source), {
      name: "eligible.png",
      tags: [],
      visibility: "public",
      archive: null,
      mimeType: "image/png",
      contentLength: source.length,
    });
    const acknowledgementMs = performance.now() - started;

    assert.equal(called, false);
    assert.ok(
      acknowledgementMs < 1_000,
      `upload acknowledgement took ${acknowledgementMs}ms`,
    );
    assert.equal(
      (await service.repository.getDerivativeJob(uploaded.id))?.status,
      "pending",
    );
    assert.equal(
      (await service.repository.getUnfurlArtifactJob(uploaded.id))?.status,
      "pending",
    );
    assert.equal(await service.getDerivative(uploaded.id, "small"), null);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let renderEntered = false;
    const processing = processNextUnfurlArtifactJob(
      service,
      "blocked-upload-proof",
      {
        onlyFileId: uploaded.id,
        generate: async () => {
          renderEntered = true;
          await blocked;
        },
      },
    );
    while (!renderEntered)
      await new Promise((resolve) => setTimeout(resolve, 1));
    assert.ok(uploaded.id, "upload response precedes blocked rendering");
    await service.update(uploaded.id, { visibility: "private" });
    release();
    assert.equal(await processing, true);
  });

  it("does not enqueue non-images", async () => {
    const uploaded = await service.upload(bytes(Buffer.from("plain")), {
      name: "plain.txt",
      tags: [],
      visibility: "private",
      archive: null,
      mimeType: "text/plain",
      contentLength: 5,
    });
    assert.equal(await service.repository.getDerivativeJob(uploaded.id), null);
    assert.equal(
      await readFile(service.storagePath(uploaded), "utf8"),
      "plain",
    );
  });

  it("fails unfurl work that exceeds the admitted whole-job deadline", async () => {
    const uploaded = await service.upload(bytes(Buffer.from("deadline")), {
      name: "deadline.txt",
      tags: [],
      visibility: "public",
      archive: null,
      mimeType: "text/plain",
      contentLength: 8,
    });
    assert.equal(
      await processNextUnfurlArtifactJob(service, "deadline-worker", {
        onlyFileId: uploaded.id,
        deadlineMs: 1,
        generate: async () => new Promise((resolve) => setTimeout(resolve, 10)),
      }),
      true,
    );
    const job = await service.repository.getUnfurlArtifactJob(uploaded.id);
    assert.equal(job?.status, "retry");
    assert.match(job?.lastError ?? "", /deadline/u);
  });

  it("commits a valid unfurl artifact after controlled native host contention", async () => {
    const workerSource = await readFile(
      new URL("./unfurl-artifact-worker.ts", import.meta.url),
      "utf8",
    );
    assert.match(
      workerSource,
      /renderOgImage\(service,\s*retainedFile,\s*model,\s*\{\s*deadlineAt,?\s*\}\)/u,
      "durable rendering must receive the admitted job's remaining deadline",
    );
    const uploaded = await service.upload(
      bytes(Buffer.from("valid artifact")),
      {
        name: "contention.txt",
        tags: [],
        visibility: "public",
        archive: null,
        mimeType: "text/plain",
        contentLength: 14,
      },
    );
    const contention = withNativeAdmission(1_000, () =>
      runKillableProcess(
        process.execPath,
        ["-e", "setTimeout(() => process.exit(0), 3000)"],
        {
          timeoutMs: 6_000,
          maxOutputBytes: 1024,
          allowSandboxForks: true,
        },
      ),
    );
    while (nativeAdmissionState().active !== 1)
      await new Promise((resolve) => setTimeout(resolve, 1));
    try {
      assert.equal(
        await processNextUnfurlArtifactJob(service, "contention-worker", {
          onlyFileId: uploaded.id,
          deadlineMs: 8_000,
        }),
        true,
      );
      const job = await service.repository.getUnfurlArtifactJob(uploaded.id);
      assert.equal(job?.status, "complete", job?.lastError ?? "missing job");
    } finally {
      await contention;
    }
  });

  it("fails async unfurl jobs closed when visibility or deletion changes during rendering", async () => {
    const source = await sharp({
      create: { width: 8, height: 8, channels: 3, background: "blue" },
    })
      .png()
      .toBuffer();

    for (const transition of ["private", "delete"] as const) {
      const uploaded = await service.upload(bytes(source), {
        name: `${transition}.png`,
        tags: [],
        visibility: "public",
        archive: null,
        mimeType: "image/png",
        contentLength: source.length,
      });
      let release!: () => void;
      let started!: () => void;
      const renderStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const renderRelease = new Promise<void>((resolve) => {
        release = resolve;
      });
      const processing = processNextUnfurlArtifactJob(
        service,
        `transition-${transition}`,
        {
          onlyFileId: uploaded.id,
          generate: async () => {
            started();
            await renderRelease;
          },
        },
      );
      await renderStarted;
      if (transition === "private")
        await service.update(uploaded.id, { visibility: "private" });
      else await service.delete(uploaded.id);
      release();
      assert.equal(await processing, true);
      assert.equal(
        await service.repository.getUnfurlArtifactJob(uploaded.id),
        null,
      );
    }
  });

  it("fails closed on same-size source replacement and symlinked derivative parents", async () => {
    for (const invalidId of [
      "short",
      "12345678",
      "../evil",
      "abc/def",
      "abc\\def",
      "ＡＢＣ１２３４",
      "abc:def",
    ])
      await assert.rejects(removeImageDerivatives(service, invalidId));
    while (await processNextDerivativeJob(service, "fixture-drain-security")) {
      // Drain unrelated jobs from prior slices.
    }
    const redPixels = Buffer.alloc(20 * 10 * 3, 0);
    const bluePixels = Buffer.alloc(20 * 10 * 3, 0);
    for (let index = 0; index < redPixels.length; index += 3) {
      redPixels[index] = 255;
      bluePixels[index + 2] = 255;
    }
    const red = await sharp(redPixels, {
      raw: { width: 20, height: 10, channels: 3 },
    })
      .tiff({ compression: "none" })
      .toBuffer();
    const blue = await sharp(bluePixels, {
      raw: { width: 20, height: 10, channels: 3 },
    })
      .tiff({ compression: "none" })
      .toBuffer();
    assert.equal(red.length, blue.length);
    const uploaded = await service.upload(bytes(red), {
      name: "identity.tiff",
      tags: [],
      visibility: "private",
      archive: null,
      mimeType: "image/tiff",
      contentLength: red.length,
    });
    await writeFile(service.storagePath(uploaded), blue);
    assert.equal(await processNextDerivativeJob(service, "source-fence"), true);
    assert.equal(await service.getDerivative(uploaded.id, "small"), null);

    const safe = await service.upload(bytes(red), {
      name: "symlink.tiff",
      tags: [],
      visibility: "private",
      archive: null,
      mimeType: "image/tiff",
      contentLength: red.length,
    });
    const outside = path.join(directory, "outside");
    await mkdir(outside);
    await mkdir(path.join(service.config.storageDir, ".image-derivatives"), {
      recursive: true,
    });
    await symlink(
      outside,
      path.join(service.config.storageDir, ".image-derivatives", safe.id),
    );
    assert.equal(
      await processNextDerivativeJob(service, "symlink-fence"),
      true,
    );
    assert.deepEqual(
      await (await import("node:fs/promises")).readdir(outside),
      [],
    );
    assert.equal(await service.getDerivative(safe.id, "small"), null);
  });

  it("rejects an original replaced by a byte-identical outside symlink", async () => {
    while (await processNextDerivativeJob(service, "source-symlink-drain")) {
      // Isolate this source-path attack from earlier jobs.
    }
    const source = await sharp({
      create: { width: 20, height: 10, channels: 3, background: "purple" },
    })
      .png()
      .toBuffer();
    const uploaded = await service.upload(bytes(source), {
      name: "outside-source.png",
      tags: [],
      visibility: "private",
      archive: null,
      mimeType: "image/png",
      contentLength: source.length,
    });
    const outside = path.join(directory, "outside-source.png");
    await writeFile(outside, source);
    await unlink(service.storagePath(uploaded));
    await symlink(outside, service.storagePath(uploaded));

    assert.equal(
      await processNextDerivativeJob(service, "source-symlink-worker"),
      true,
    );
    assert.equal(await service.getDerivative(uploaded.id, "small"), null);
    assert.match(
      (await service.repository.getDerivativeJob(uploaded.id))?.lastError ?? "",
      /symlink|regular|safe|storage/u,
    );
  });

  it("keeps immutable attempt bytes unpublished and cleans them after DB commit failure", async () => {
    while (await processNextDerivativeJob(service, "db-failure-drain")) {
      // Isolate the injected commit failure from earlier jobs.
    }
    const source = await sharp({
      create: { width: 20, height: 10, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const uploaded = await service.upload(bytes(source), {
      name: "db-failure.png",
      tags: [],
      visibility: "private",
      archive: null,
      mimeType: "image/png",
      contentLength: source.length,
    });
    const originalComplete = service.repository.completeDerivativeJob.bind(
      service.repository,
    );
    service.repository.completeDerivativeJob = async () => {
      throw new Error("synthetic DB commit failure");
    };
    try {
      assert.equal(await processNextDerivativeJob(service, "db-failure"), true);
    } finally {
      service.repository.completeDerivativeJob = originalComplete;
    }
    assert.equal(await service.getDerivative(uploaded.id, "small"), null);
    const revisionDirectory = path.join(
      service.config.storageDir,
      ".image-derivatives",
      uploaded.id,
      DERIVATIVE_REVISION,
    );
    const remaining = await (
      await import("node:fs/promises")
    )
      .readdir(revisionDirectory, { recursive: true })
      .catch(() => []);
    assert.deepEqual(remaining, []);
  });

  it("claims once, stores namespaced bytes, survives restart, and cascades cleanup", async () => {
    while (await processNextDerivativeJob(service, "fixture-drain")) {
      // Isolate this claim race from eligible uploads created by earlier tests.
    }
    const source = await sharp({
      create: { width: 1000, height: 500, channels: 3, background: "green" },
    })
      .png()
      .toBuffer();
    const uploaded = await service.upload(bytes(source), {
      name: "worker.png",
      tags: [],
      visibility: "private",
      archive: null,
      mimeType: "image/png",
      contentLength: source.length,
    });

    const claims = await Promise.all([
      service.repository.claimDerivativeJob(
        "worker-a",
        new Date(),
        30_000,
        uploaded.id,
      ),
      service.repository.claimDerivativeJob(
        "worker-b",
        new Date(),
        30_000,
        uploaded.id,
      ),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(
      await service.repository.requeueDerivativeJob(uploaded.id),
      false,
    );
    const owner = claims.find(Boolean)!.leaseOwner!;
    const claimedAt = new Date(claims.find(Boolean)!.updatedAt);
    assert.equal(
      await service.repository.completeDerivativeJob(
        uploaded.id,
        owner,
        [],
        new Date(claimedAt.getTime() + 31_000),
      ),
      false,
      "expired owners cannot complete",
    );
    await service.repository.failDerivativeJob(
      uploaded.id,
      owner,
      "expired failure must be fenced",
      1,
      new Date(claimedAt.getTime() + 31_000),
    );
    assert.equal(
      (await service.repository.getDerivativeJob(uploaded.id))?.status,
      "processing",
      "expired owners cannot fail the job",
    );
    assert.equal(
      await service.repository.renewDerivativeLease(
        uploaded.id,
        owner,
        new Date(claimedAt.getTime() + 1_000),
        30_000,
      ),
      true,
      "current owner renews the lease",
    );
    const renewedExpiry = new Date(
      (await service.repository.getDerivativeJob(uploaded.id))!.leaseExpiresAt!,
    );
    const reclaimed = await service.repository.claimDerivativeJob(
      "worker-reclaimed",
      new Date(renewedExpiry.getTime() + 1),
      30_000,
      uploaded.id,
    );
    assert.equal(reclaimed?.leaseOwner, "worker-reclaimed");
    await service.repository.failDerivativeJob(
      uploaded.id,
      "worker-reclaimed",
      "synthetic interrupted attempt",
      1,
      new Date(claimedAt.getTime() + 32_000),
    );
    const failedReclaim = await service.repository.getDerivativeJob(
      uploaded.id,
    );
    assert.equal(
      failedReclaim?.status,
      "failed",
      JSON.stringify(failedReclaim),
    );
    assert.equal(
      await service.repository.requeueDerivativeJob(uploaded.id),
      true,
    );
    assert.equal(await processNextDerivativeJob(service, "worker-c"), true);

    const small = await service.getDerivative(uploaded.id, "small");
    assert.ok(small);
    assert.match(
      small.storageKey,
      /^\.image-derivatives\/[0-9A-Za-z]{7}\/image-derivatives-v1\/[0-9a-f-]{36}\/small\.webp$/u,
    );
    const storedBytes = await readFile(
      path.join(service.config.storageDir, small.storageKey),
    );
    assert.equal((await sharp(storedBytes).metadata()).width, 768);

    await service.update(uploaded.id, { visibility: "public" });
    setFileServiceForTests(service);
    const context = {
      params: Promise.resolve({ id: uploaded.id, profile: "small" }),
    };
    const full = await getDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`),
      context,
    );
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), "image/webp");
    assert.deepEqual(Buffer.from(await full.arrayBuffer()), storedBytes);
    const etag = full.headers.get("etag")!;
    const notModified = await getDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`, {
        headers: { "if-none-match": etag },
      }),
      context,
    );
    assert.equal(notModified.status, 304);
    assert.equal(await notModified.text(), "");
    const preconditionFailed = await getDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`, {
        headers: { "if-match": '"different"' },
      }),
      context,
    );
    assert.equal(preconditionFailed.status, 412);
    assert.equal(await preconditionFailed.text(), "");
    for (const method of ["GET", "HEAD"] as const) {
      const request = new Request(
        `https://files.example.test/raw/${uploaded.id}/small`,
        {
          method,
          headers: {
            "if-unmodified-since": "Wed, 01 Jan 2020 00:00:00 GMT",
            range: "bytes=0-9",
          },
        },
      );
      const stale =
        method === "HEAD"
          ? await headDerivativeRoute(request, context)
          : await getDerivativeRoute(request, context);
      assert.equal(stale.status, 412);
      assert.equal(await stale.text(), "");
    }
    const modifiedSince = await getDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`, {
        headers: { "if-modified-since": "Wed, 31 Dec 2099 23:59:59 GMT" },
      }),
      context,
    );
    assert.equal(modifiedSince.status, 304);
    const ignoredRange = await getDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`, {
        headers: { range: "bytes=0-9", "if-range": '"different"' },
      }),
      context,
    );
    assert.equal(ignoredRange.status, 200);
    assert.deepEqual(
      Buffer.from(await ignoredRange.arrayBuffer()),
      storedBytes,
    );
    const head = await headDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`, {
        method: "HEAD",
      }),
      context,
    );
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    const partial = await getDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`, {
        headers: { range: "bytes=0-9" },
      }),
      context,
    );
    assert.equal(partial.status, 206);
    assert.deepEqual(
      Buffer.from(await partial.arrayBuffer()),
      storedBytes.subarray(0, 10),
    );
    const unsatisfiableHead = await headDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`, {
        method: "HEAD",
        headers: { range: `bytes=${storedBytes.length + 1}-` },
      }),
      context,
    );
    assert.equal(unsatisfiableHead.status, 416);
    assert.equal(unsatisfiableHead.headers.get("accept-ranges"), "bytes");
    assert.equal(
      unsatisfiableHead.headers.get("content-range"),
      `bytes */${storedBytes.length}`,
    );
    assert.equal(await unsatisfiableHead.text(), "");
    await service.update(uploaded.id, { visibility: "private" });
    const hidden = await getDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`),
      context,
    );
    const missing = await getDerivativeRoute(
      new Request("https://files.example.test/raw/0000000/small"),
      { params: Promise.resolve({ id: "0000000", profile: "small" }) },
    );
    assert.equal(hidden.status, 404);
    assert.equal(await hidden.text(), await missing.text());

    await service.close();
    service = await FileService.create({
      token: "fixture-token-with-sufficient-entropy",
      databaseUrl: `file:${path.join(directory, "files.db")}`,
      storageDir: path.join(directory, "objects"),
      publicUrl: "https://files.example.test",
      maxUploadBytes: 16 * 1024 * 1024,
      minFreeBytes: 0,
    });
    const restarted = await service.getDerivative(uploaded.id, "small");
    assert.ok(restarted);
    assert.deepEqual(
      await readFile(
        path.join(service.config.storageDir, restarted.storageKey),
      ),
      storedBytes,
    );
    const objectPath = path.join(
      service.config.storageDir,
      restarted.storageKey,
    );
    await service.update(uploaded.id, { visibility: "public" });
    setFileServiceForTests(service);
    await (await import("node:fs/promises")).unlink(objectPath);
    const unavailableGet = await getDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`),
      context,
    );
    const unavailableHead = await headDerivativeRoute(
      new Request(`https://files.example.test/raw/${uploaded.id}/small`, {
        method: "HEAD",
      }),
      context,
    );
    const unavailableMissing = await getDerivativeRoute(
      new Request("https://files.example.test/raw/0000000/small"),
      { params: Promise.resolve({ id: "0000000", profile: "small" }) },
    );
    assert.equal(unavailableGet.status, 404);
    assert.equal(unavailableHead.status, 404);
    assert.equal(await unavailableGet.text(), await unavailableMissing.text());
    assert.equal(await unavailableHead.text(), "");
    const corrupted = Buffer.from(storedBytes);
    corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
    await writeFile(objectPath, corrupted);
    assert.equal(
      (
        await getDerivativeRoute(
          new Request(`https://files.example.test/raw/${uploaded.id}/small`),
          context,
        )
      ).status,
      404,
    );
    assert.equal(
      (
        await headDerivativeRoute(
          new Request(`https://files.example.test/raw/${uploaded.id}/small`, {
            method: "HEAD",
          }),
          context,
        )
      ).status,
      404,
    );
    await writeFile(objectPath, storedBytes);
    await service.delete(uploaded.id);
    assert.equal(await service.repository.getDerivativeJob(uploaded.id), null);
    await assert.rejects(
      access(
        path.join(service.config.storageDir, ".image-derivatives", uploaded.id),
      ),
      { code: "ENOENT" },
    );
  });

  it("retries malformed sources to terminal failure and permits an explicit safe requeue", async () => {
    const malformed = await service.upload(bytes(Buffer.from("not-a-raster")), {
      name: "malformed.png",
      tags: [],
      visibility: "private",
      archive: null,
      mimeType: "image/png",
      contentLength: 12,
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await service.repository.requeueDerivativeJob(malformed.id);
      assert.equal(
        await processNextDerivativeJob(service, `failure-${attempt}`),
        true,
      );
    }
    assert.equal(
      (await service.repository.getDerivativeJob(malformed.id))?.status,
      "failed",
    );
    assert.equal(
      await service.repository.requeueDerivativeJob(malformed.id),
      true,
    );
    assert.equal(
      (await service.repository.getDerivativeJob(malformed.id))?.status,
      "pending",
    );
  });

  it("enqueues legacy raster backfill in a bounded low-priority batch", async () => {
    const source = await sharp({
      create: { width: 8, height: 4, channels: 3, background: "yellow" },
    })
      .png()
      .toBuffer();
    const now = new Date().toISOString();
    for (const id of ["LegacyA", "LegacyB", "LegacyC"]) {
      await writeFile(path.join(service.config.storageDir, id), source);
      await service.repository.insert(
        {
          id,
          name: `${id}.png`,
          size: source.length,
          mimeType: "image/png",
          sha256: "a".repeat(64),
          visibility: "private",
          ownerId: null,
          storageKey: id,
          archive: null,
          createdAt: now,
          updatedAt: now,
        },
        [],
        false,
      );
    }
    const cadenceStart = new Date("2030-01-01T00:00:00.000Z");
    assert.equal(
      await service.repository.enqueueDerivativeBackfill(2, cadenceStart),
      0,
      "first startup persists cadence without scanning",
    );
    const peers = await Promise.all([
      FileRepository.create(service.config.databaseUrl),
      FileRepository.create(service.config.databaseUrl),
    ]);
    const grants = await Promise.all([
      service.repository.enqueueDerivativeBackfill(
        4,
        new Date(cadenceStart.getTime() + 60_000),
      ),
      peers[0].enqueueDerivativeBackfill(
        4,
        new Date(cadenceStart.getTime() + 60_000),
      ),
      peers[1].enqueueDerivativeBackfill(
        4,
        new Date(cadenceStart.getTime() + 60_000),
      ),
    ]);
    assert.equal(
      grants.reduce((sum, value) => sum + value, 0),
      3,
    );
    assert.equal(
      await service.repository.enqueueDerivativeBackfill(
        4,
        new Date(cadenceStart.getTime() + 61_000),
      ),
      0,
    );
    const jobs = await Promise.all(
      ["LegacyA", "LegacyB", "LegacyC"].map((id) =>
        service.repository.getDerivativeJob(id),
      ),
    );
    assert.equal(jobs.filter(Boolean).length, 3);
    assert.ok(jobs.filter(Boolean).every((job) => job!.priority < 0));
    const preferredUpload = await service.upload(bytes(source), {
      name: "new-upload.png",
      tags: [],
      visibility: "private",
      archive: null,
      mimeType: "image/png",
      contentLength: source.length,
    });
    const aged = await service.repository.claimDerivativeJob(
      "fairness-worker",
      new Date(cadenceStart.getTime() + 6 * 60_000),
    );
    assert.ok(aged);
    assert.ok(
      aged.priority < 0,
      `aged legacy job must outrank sustained upload ${preferredUpload.id}`,
    );
    await Promise.all(peers.map((peer) => peer.close()));
  });
});

describe("stored stills for videos and PDFs", { concurrency: false }, () => {
  const token = "fixture-token-with-sufficient-entropy";
  let directory: string;
  let service: FileService;
  let video: Buffer;
  let pdf: Buffer;

  const open = () =>
    FileService.create({
      token,
      databaseUrl: `file:${path.join(directory, "files.db")}`,
      storageDir: path.join(directory, "objects"),
      publicUrl: "https://files.example.test",
      maxUploadBytes: 16 * 1024 * 1024,
      minFreeBytes: 0,
    });

  const upload = (
    source: Buffer,
    name: string,
    mimeType: string,
    visibility: "public" | "protected" | "private",
  ) =>
    service.upload(bytes(source), {
      name,
      tags: [],
      visibility,
      archive: null,
      mimeType,
      contentLength: source.length,
    });

  const insertLegacy = async (
    id: string,
    mimeType: string,
    source: Buffer,
    createdAt: Date,
    size = source.length,
  ) => {
    if (size === source.length)
      await writeFile(path.join(service.config.storageDir, id), source);
    await service.repository.insert(
      {
        id,
        name: id,
        size,
        mimeType,
        sha256: createHash("sha256").update(source).digest("hex"),
        visibility: "private",
        ownerId: null,
        storageKey: id,
        archive: null,
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
      },
      [],
    );
  };

  const request = (id: string, authorized = false, profile = "thumbnail") =>
    getDerivativeRoute(
      new Request(`https://files.example.test/raw/${id}/${profile}`, {
        headers: authorized ? { authorization: `Bearer ${token}` } : {},
      }),
      { params: Promise.resolve({ id, profile }) },
    );

  const averageColor = async (source: Buffer) => {
    const { channels } = await sharp(source).stats();
    return channels.slice(0, 3).map((channel) => channel.mean);
  };

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "fs-stills-test-"));
    await warmPreviewMediaTools();
    assert.ok(ffmpegPath, "ffmpeg-static must provide a packaged binary");
    const videoPath = path.join(directory, "red.mp4");
    const result = spawnSync(
      ffmpegPath,
      [
        ...["-f", "lavfi", "-i", "color=c=red:s=64x36:d=0.3"],
        ...["-an", "-c:v", "libx264", "-pix_fmt", "yuv420p"],
        videoPath,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(result.status, 0, result.stderr);
    video = await readFile(videoPath);
    const document = await PDFDocument.create();
    document.addPage([300, 400]).drawRectangle({
      x: 0,
      y: 0,
      width: 300,
      height: 400,
      color: rgb(0, 0, 1),
    });
    document.addPage([300, 400]);
    pdf = Buffer.from(await document.save({ useObjectStreams: false }));
  });

  beforeEach(async () => {
    service = await open();
    setFileServiceForTests(service);
  });

  afterEach(async () => {
    setFileServiceForTests(null);
    await service.close();
    for (const name of await readdir(directory))
      if (name !== "red.mp4")
        await rm(path.join(directory, name), { recursive: true, force: true });
  });

  after(() => rm(directory, { recursive: true, force: true }));

  it("stores a frame or first page for new uploads of every visibility", async () => {
    for (const visibility of ["public", "protected", "private"] as const) {
      for (const [source, name, mimeType, aspect, color] of [
        [video, "clip.mp4", "video/mp4", 64 / 36, 0],
        [pdf, "report.pdf", "application/pdf", 3 / 4, 2],
      ] as const) {
        const file = await upload(source, name, mimeType, visibility);
        assert.equal(
          (await service.repository.getDerivativeJob(file.id))?.status,
          "pending",
        );
        assert.equal(await processNextDerivativeJob(service, "stills"), true);
        const job = await service.repository.getDerivativeJob(file.id);
        assert.equal(job?.status, "complete", job?.lastError ?? "missing job");

        for (const profile of ["thumbnail", "small", "standard"] as const) {
          const stored = await service.getDerivative(file.id, profile);
          assert.ok(stored);
          const output = await readFile(
            path.join(service.config.storageDir, stored.storageKey),
          );
          const metadata = await sharp(output).metadata();
          assert.equal(metadata.format, "webp");
          assert.equal(metadata.width, stored.width);
          assert.ok(stored.width <= DERIVATIVE_PROFILES[profile].maxWidth);
          assert.ok(
            Math.abs(stored.width / stored.height - aspect) < 0.02,
            `${name} ${profile} is ${stored.width}x${stored.height}`,
          );
          const mean = await averageColor(output);
          assert.ok(mean[color]! > 200, `${name} shows its own pixels`);
          assert.ok(mean[(color + 1) % 3]! < 60);
          assert.deepEqual(
            await readdir(
              path.dirname(
                path.join(service.config.storageDir, stored.storageKey),
              ),
            ),
            ["small.webp", "standard.webp", "thumbnail.webp"],
          );
        }
        assert.deepEqual(await readFile(service.storagePath(file)), source);

        const anonymous = await request(file.id);
        if (visibility === "public") {
          assert.equal(anonymous.status, 200);
          assert.equal(anonymous.headers.get("content-type"), "image/webp");
        } else {
          const missing = await request("0000000");
          assert.equal(anonymous.status, 404);
          assert.equal(await anonymous.text(), await missing.text());
          assert.equal((await request(file.id, true)).status, 200);
        }
      }
    }
  });

  it("hands the encoder process the extracted still instead of the source", async () => {
    const entry = path.join(directory, "encoder.cjs");
    await writeFile(
      entry,
      `const fs=require("node:fs");const {sourcePath}=JSON.parse(fs.readFileSync(0,"utf8"));const bytes=fs.readFileSync(sourcePath).toString("base64");const output={bytes,width:1,height:1};process.stdout.write(JSON.stringify({thumbnail:output,small:output,standard:output}));`,
    );
    const file = await upload(video, "clip.mp4", "video/mp4", "private");
    await processNextDerivativeJob(service, "stills", { workerEntry: entry });
    const stored = await service.getDerivative(file.id, "thumbnail");
    assert.ok(stored);
    const input = await sharp(
      path.join(service.config.storageDir, stored.storageKey),
    ).metadata();
    assert.equal(input.format, "png");
    assert.deepEqual([input.width, input.height], [64, 36]);
  });

  it("reports a photo the way it is shown, sideways or nearly square", async () => {
    const photo = (width: number, height: number, orientation: number) =>
      sharp({ create: { width, height, channels: 3, background: "teal" } })
        .withMetadata({ orientation })
        .jpeg()
        .toBuffer();
    for (const [width, height, orientation, shown] of [
      [60, 40, 1, { width: 60, height: 40 }],
      [60, 40, 6, { width: 40, height: 60 }],
      [4001, 4000, 1, { width: 4001, height: 4000 }],
    ] as const) {
      const file = await upload(
        await photo(width, height, orientation),
        "photo.jpg",
        "image/jpeg",
        "private",
      );
      await processNextDerivativeJob(service, "stills");
      assert.ok(await service.getDerivative(file.id, "standard"));
      assert.deepEqual(await service.imageDimensions(file), shown);
    }
  });

  it("sends the large view of a moving PNG to the original", async () => {
    const still = await sharp({
      create: { width: 40, height: 30, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    // An animation is announced right after the header.
    const chunk = Buffer.concat([Buffer.from("acTL"), Buffer.alloc(8)]);
    const [length, checksum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(8);
    checksum.writeUInt32BE(crc32(chunk));
    const moving = Buffer.concat([
      still.subarray(0, 33),
      ...[length, chunk, checksum],
      still.subarray(33),
    ]);
    const flat = await upload(still, "still.png", "image/png", "private");
    const moves = await upload(moving, "moves.png", "image/png", "private");
    assert.equal(await processNextDerivativeJob(service, "stills"), true);
    assert.equal(await processNextDerivativeJob(service, "stills"), true);

    assert.equal((await request(flat.id, true, "standard")).status, 200);
    const sent = await request(moves.id, true, "standard");
    assert.equal(sent.status, 302);
    assert.equal(sent.headers.get("location"), `/raw/${moves.id}`);
    assert.equal((await request(moves.id, true)).status, 200);
    assert.equal((await request(moves.id, false, "standard")).status, 404);
  });

  it("keeps a video's own shape and looks past a blank opening", async () => {
    const recording = path.join(directory, "recording.mp4");
    const result = spawnSync(
      ffmpegPath!,
      [
        ...["-f", "lavfi", "-i", "color=c=black:s=90x160:d=0.2:r=20"],
        ...["-f", "lavfi", "-i", "color=c=red:s=90x160:d=2.8:r=20"],
        ...["-filter_complex", "[0][1]concat=n=2:v=1", "-an"],
        ...["-c:v", "libx264", "-pix_fmt", "yuv420p", recording],
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(result.status, 0, result.stderr);
    const file = await upload(
      await readFile(recording),
      "recording.mp4",
      "video/mp4",
      "private",
    );
    await processNextDerivativeJob(service, "stills");
    const stored = await service.getDerivative(file.id, "standard");
    assert.ok(stored);
    assert.deepEqual([stored.width, stored.height], [90, 160]);
    const [red] = await averageColor(
      await readFile(path.join(service.config.storageDir, stored.storageKey)),
    );
    assert.ok(red! > 200, "the still comes from after the black opening");
  });

  it("backfills old videos and PDFs behind new uploads and old images", async () => {
    const png = await sharp({
      create: { width: 40, height: 20, channels: 3, background: "yellow" },
    })
      .png()
      .toBuffer();
    const old = (minute: number) => new Date(Date.UTC(2025, 0, 1, 0, minute));
    await insertLegacy("Video01", "video/mp4", video, old(1));
    await insertLegacy("PdfFile", "application/pdf", pdf, old(2));
    await insertLegacy("Video02", "video/quicktime", video, old(3));
    await insertLegacy("Image01", "image/png", png, old(4));
    await insertLegacy("Image02", "image/png", png, old(5));
    await insertLegacy("Image03", "image/png", png, old(6));
    await insertLegacy("NoStill", "text/plain", Buffer.from("text"), old(7));

    const start = Date.now() - 4 * 60_000;
    const backfill = (minute: number) =>
      service.repository.enqueueDerivativeBackfill(
        4,
        new Date(start + minute * 60_000),
      );
    const statuses = async () =>
      Object.fromEntries(
        await Promise.all(
          [
            "Image01",
            "Image02",
            "Image03",
            "Video01",
            "PdfFile",
            "Video02",
          ].map(async (id) => [
            id,
            (await service.repository.getDerivativeJob(id))?.status,
          ]),
        ),
      ) as Record<string, string | undefined>;

    assert.equal(
      await backfill(0),
      0,
      "the first pass only starts the cadence",
    );
    assert.equal(await backfill(1), 4);
    assert.deepEqual(await statuses(), {
      Image01: "pending",
      Image02: "pending",
      Image03: "pending",
      Video01: "pending",
      PdfFile: undefined,
      Video02: undefined,
    });
    assert.equal(await backfill(2), 1);
    assert.equal(await backfill(3), 0, "two unsettled stills are the most");

    const fresh = await upload(png, "fresh.png", "image/png", "private");
    const order: string[] = [];
    const claim = service.repository.claimDerivativeJob.bind(
      service.repository,
    );
    service.repository.claimDerivativeJob = async (...arguments_) => {
      const job = await claim(...arguments_);
      if (job) order.push(job.fileId);
      return job;
    };
    while (await processNextDerivativeJob(service, "backfill")) {
      // Drain everything granted so far.
    }
    assert.deepEqual(order, [
      fresh.id,
      "Image01",
      "Image02",
      "Image03",
      "Video01",
      "PdfFile",
    ]);
    assert.equal(await backfill(4), 1, "settled stills free their slots");
    while (await processNextDerivativeJob(service, "backfill")) {
      // Drain the last still.
    }
    assert.ok(
      Object.values(await statuses()).every((status) => status === "complete"),
    );
    assert.equal(await service.repository.getDerivativeJob("NoStill"), null);

    const image = await service.getDerivative("Image01", "small");
    assert.ok(image);
    assert.deepEqual(
      await readFile(path.join(service.config.storageDir, image.storageKey)),
      (await generateImageDerivatives(png)).small.bytes,
      "images are still encoded straight from their own bytes",
    );
  });

  it("fails input without a still for good and never enqueues it again", async () => {
    const broken = [
      await upload(
        Buffer.from("\0not a video"),
        "broken.mp4",
        "video/mp4",
        "private",
      ),
      await upload(
        Buffer.from("%PDF-1.4\n(readable text) Tj\n%%EOF"),
        "broken.pdf",
        "application/pdf",
        "public",
      ),
    ];
    for (const file of broken) {
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        if (attempt > 1) await service.repository.requeueDerivativeJob(file.id);
        assert.equal(await processNextDerivativeJob(service, "stills"), true);
        const job = await service.repository.getDerivativeJob(file.id);
        assert.equal(job?.attempts, attempt);
        assert.equal(job.status, attempt === 5 ? "failed" : "retry");
        assert.match(job.lastError ?? "", /no video frame or PDF page/u);
      }
    }
    // No object is written, so any attempt to read it would report ENOENT.
    await insertLegacy(
      "TooLong",
      "video/mp4",
      video,
      new Date("2025-01-01T00:00:00.000Z"),
      STILL_SOURCE_MAX_BYTES + 1,
    );
    const start = Date.now() - 10 * 60_000;
    const backfill = (minute: number) =>
      service.repository.enqueueDerivativeBackfill(
        4,
        new Date(start + minute * 60_000),
      );
    assert.equal(await backfill(0), 0);
    assert.equal(await backfill(1), 1);
    assert.equal(await processNextDerivativeJob(service, "stills"), true);
    const oversized = await service.repository.getDerivativeJob("TooLong");
    assert.equal(oversized?.status, "failed");
    assert.equal(oversized?.attempts, 1);
    assert.match(oversized?.lastError ?? "", /byte limit/u);

    const ids = [...broken.map((file) => file.id), "TooLong"];
    const settled = await Promise.all(
      ids.map((id) => service.repository.getDerivativeJob(id)),
    );
    await service.close();
    service = await open();
    setFileServiceForTests(service);
    for (const minute of [2, 3, 4]) assert.equal(await backfill(minute), 0);
    assert.equal(await processNextDerivativeJob(service, "restarted"), false);
    assert.deepEqual(
      await Promise.all(
        ids.map((id) => service.repository.getDerivativeJob(id)),
      ),
      settled,
    );
    for (const id of ids) {
      assert.equal((await request(id, true)).status, 404);
      assert.deepEqual(
        await readdir(
          path.join(service.config.storageDir, ".image-derivatives", id),
          { recursive: true },
        ).catch(() => [DERIVATIVE_REVISION]),
        [DERIVATIVE_REVISION],
        "a failed attempt leaves no bytes behind",
      );
    }
    assert.deepEqual(
      await readFile(service.storagePath(broken[0]!), "utf8"),
      "\0not a video",
    );
  });

  it("tells TypeScript from the video format that shares its ending", async () => {
    const outcomes: (Error | undefined)[] = [];
    const process = () =>
      processNextDerivativeJob(service, "stills", {
        onOutcome: (error) => outcomes.push(error),
      });
    const code = Buffer.from("export const answer: number = 42;\n");
    // The command line sends no type, and Chrome sends the video one.
    for (const sent of ["application/octet-stream", "video/mp2t"]) {
      const file = await upload(code, "module.ts", sent, "private");
      assert.equal(file.mimeType, "text/x-typescript");
    }
    assert.equal(await process(), false, "text is not queued for a picture");

    // Uploaded before the server knew the difference.
    await insertLegacy("OldCode", "video/mp2t", code, new Date(2025, 0, 1));
    const minutesAgo = (minutes: number) =>
      service.repository.enqueueDerivativeBackfill(
        4,
        new Date(Date.now() - minutes * 60_000),
      );
    await minutesAgo(9);
    assert.equal(await minutesAgo(6), 1);
    const recordingPath = path.join(directory, "recording.ts");
    const result = spawnSync(
      ffmpegPath!,
      ["-i", path.join(directory, "red.mp4"), "-f", "mpegts", recordingPath],
      { encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(result.status, 0, result.stderr);
    const recording = await upload(
      await readFile(recordingPath),
      "recording.ts",
      "application/octet-stream",
      "private",
    );
    assert.equal(recording.mimeType, "video/mp2t");

    assert.equal(await process(), true);
    assert.equal(await process(), true);
    assert.deepEqual(outcomes, [undefined, undefined]);
    assert.equal(
      (await service.repository.getDerivativeJob(recording.id))?.status,
      "complete",
    );
    const corrected = await service.get("OldCode");
    assert.equal(corrected?.mimeType, "text/x-typescript");
    assert.equal(await service.repository.getDerivativeJob("OldCode"), null);
    assert.equal(await minutesAgo(3), 0, "and it is not queued again");
  });

  it("makes a new link preview when a shared file's type is corrected", async () => {
    const { repository } = service;
    const code = Buffer.from("export const shared = true;\n");
    await insertLegacy("Shared1", "video/mp2t", code, new Date(2025, 0, 1));
    await service.update("Shared1", { visibility: "public" });
    const before = (await service.get("Shared1"))!;
    const { client } = repository as unknown as { client: Client };
    // One from before link previews were made ahead of time has no job.
    await insertLegacy("NoCard1", "video/mp2t", code, new Date(2025, 0, 2));
    await client.execute(
      "UPDATE files SET visibility = 'public' WHERE id = 'NoCard1'",
    );
    await repository.correctMimeType(
      (await service.get("NoCard1"))!,
      "text/x-typescript",
    );
    assert.equal(
      (await repository.getUnfurlArtifactJob("NoCard1"))?.status,
      "pending",
    );
    await client.execute({
      sql: `UPDATE unfurl_artifact_jobs
        SET status = 'complete', attempts = 1, last_error = 'old'
        WHERE file_id = ?`,
      args: [before.id],
    });
    while (Date.now() <= Date.parse(before.updatedAt))
      await new Promise((resolve) => setTimeout(resolve, 1));
    await repository.correctMimeType(before, "text/x-typescript");
    const after = (await service.get("Shared1"))!;
    assert.equal(after.mimeType, "text/x-typescript");
    assert.ok(after.updatedAt > before.updatedAt, "so no old copy is reused");
    const job = await repository.getUnfurlArtifactJob(before.id);
    assert.deepEqual(
      [job?.status, job?.attempts, job?.lastError],
      ["pending", 0, null],
    );
    // The bytes were replaced meanwhile, so the correction is out of date.
    await repository.correctMimeType(
      { ...after, sha256: "0".repeat(64) },
      "video/mp4",
    );
    assert.equal((await service.get("Shared1"))?.mimeType, "text/x-typescript");
  });

  it("matches the size limit of the preview extractor", async () => {
    const missing = {
      trustedMime: "video/mp4",
      name: "missing.mp4",
      sha256: "a".repeat(64),
      sourcePath: path.join(directory, "missing"),
    };
    const over = await derivePreview({
      ...missing,
      size: STILL_SOURCE_MAX_BYTES + 1,
    });
    assert.equal(over.visual.kind, "binary", "larger sources are never opened");
    await assert.rejects(
      derivePreview({ ...missing, size: STILL_SOURCE_MAX_BYTES }),
      isPreviewSourceUnavailable,
    );
  });
});
