import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { access, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createClient } from "@libsql/client";
import ffmpegPath from "ffmpeg-static";
import { PDFDocument, rgb } from "pdf-lib";
import sharp from "sharp";
import { ZipFile } from "yazl";

const serverRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const requestedRoot = process.env.OG_E2E_DIR;
const e2eRoot = requestedRoot
  ? path.resolve(requestedRoot)
  : await mkdtemp(path.join(os.tmpdir(), "file-hosting-standalone-"));
const mode = process.env.OG_E2E_MODE === "compiled" ? "compiled" : "standalone";
const appRoot = path.join(e2eRoot, "app");
const dataRoot = path.join(e2eRoot, "data");

async function availablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.equal(typeof address, "object");
  const port = address.port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function docx(text) {
  const archive = new ZipFile();
  archive.addBuffer(
    Buffer.from(
      `<?xml version="1.0"?><w:document xmlns:w="urn:test"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
    ),
    "word/document.xml",
  );
  archive.end();
  const chunks = [];
  for await (const chunk of archive.outputStream)
    chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function pdf() {
  const document = await PDFDocument.create();
  const page = document.addPage([600, 315]);
  page.drawRectangle({
    x: 0,
    y: 0,
    width: 600,
    height: 315,
    color: rgb(0.85, 0.2, 0.1),
  });
  page.drawText("STANDALONE PDF BYTES", { x: 40, y: 150, size: 28 });
  return Buffer.from(await document.save({ useObjectStreams: false }));
}

async function video() {
  assert.ok(ffmpegPath);
  const output = path.join(e2eRoot, "fixture.mp4");
  const result = spawnSync(
    ffmpegPath,
    [
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:s=96x54:d=0.3",
      "-an",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-y",
      output,
    ],
    { encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  return await import("node:fs/promises").then(({ readFile }) =>
    readFile(output),
  );
}

async function audio(withArtwork) {
  assert.ok(ffmpegPath);
  const output = path.join(e2eRoot, withArtwork ? "art.mp3" : "tone.mp3");
  const args = [
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=8000:duration=0.4",
  ];
  if (withArtwork) {
    args.push(
      "-f",
      "lavfi",
      "-i",
      "color=c=red:s=64x64:d=0.1",
      "-map",
      "0:a",
      "-map",
      "1:v:0",
      "-c:v",
      "png",
      "-disposition:v",
      "attached_pic",
      "-id3v2_version",
      "3",
    );
  }
  args.push("-c:a", "libmp3lame", "-y", output);
  const result = spawnSync(ffmpegPath, args, {
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  return await import("node:fs/promises").then(({ readFile }) =>
    readFile(output),
  );
}

if (mode === "standalone") {
  await rm(appRoot, { recursive: true, force: true });
  await mkdir(appRoot, { recursive: true });
  await cp(path.join(serverRoot, ".next", "standalone"), appRoot, {
    recursive: true,
  });
  await mkdir(path.join(appRoot, ".next"), { recursive: true });
  await cp(
    path.join(serverRoot, ".next", "static"),
    path.join(appRoot, ".next", "static"),
    { recursive: true },
  );
  for (const required of [
    "node_modules/@twemoji/svg/license",
    "node_modules/@twemoji/svg/readme.md",
    "node_modules/@napi-rs/canvas",
    "node_modules/sharp",
  ]) {
    await access(path.join(appRoot, required));
  }
  await assert.rejects(
    access(path.join(appRoot, "node_modules", "typescript")),
    { code: "ENOENT" },
    "standalone must exclude the TypeScript build toolchain",
  );
}
await rm(dataRoot, { recursive: true, force: true });
await mkdir(dataRoot, { recursive: true });

const launchRoot = mode === "standalone" ? appRoot : serverRoot;
if (mode === "standalone") {
  await video();
  const mediaFixture = path.join(e2eRoot, "fixture.mp4");
  for (const [selector, executable] of [
    [
      "ffprobe",
      path.join(
        launchRoot,
        "node_modules/ffprobe-static/bin",
        process.platform,
        process.arch,
        process.platform === "win32" ? "ffprobe.exe" : "ffprobe",
      ),
    ],
    [
      "ffmpeg",
      path.join(
        launchRoot,
        "node_modules/ffmpeg-static",
        process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
      ),
    ],
  ]) {
    const probe = spawnSync(executable, ["-version"], {
      encoding: "utf8",
      timeout: 20_000,
    });
    assert.equal(probe.status, 0, probe.stderr || probe.error?.message);
    if (process.platform === "darwin") {
      const mediaArguments =
        selector === "ffprobe"
          ? [
              "-v",
              "error",
              "-protocol_whitelist",
              "file,pipe",
              "-show_entries",
              "format=duration:stream=codec_type,width,height",
              "-of",
              "json",
              mediaFixture,
            ]
          : [
              "-v",
              "error",
              "-nostdin",
              "-protocol_whitelist",
              "file,pipe",
              "-i",
              mediaFixture,
              "-frames:v",
              "1",
              "-vf",
              "scale=1200:630:force_original_aspect_ratio=increase,crop=1200:630",
              "-an",
              "-sn",
              "-dn",
              "-f",
              "image2pipe",
              "-vcodec",
              "png",
              "pipe:1",
            ];
      const sandboxedProbe = spawnSync(
        "/usr/bin/sandbox-exec",
        [
          "-p",
          "(version 1)(allow default)(deny network*)",
          process.execPath,
          path.join(launchRoot, "runtime/media-command-worker.mjs"),
          selector,
          ...mediaArguments,
        ],
        { encoding: null, maxBuffer: 8 * 1024 * 1024, timeout: 20_000 },
      );
      assert.equal(
        sandboxedProbe.status,
        0,
        `${selector}: ${sandboxedProbe.stderr?.toString() || sandboxedProbe.error?.message || "failed"}`,
      );
    }
  }
}
const launchEntry =
  mode === "standalone"
    ? "server.js"
    : path.join(".next", "standalone", "server.js");
const port = await availablePort();
const token = "synthetic-standalone-token-with-enough-entropy";
const origin = `http://127.0.0.1:${port}`;
const runtimeEnv = {
  ...process.env,
  HOSTNAME: "127.0.0.1",
  PORT: String(port),
  FS_TOKEN: token,
  FS_PUBLIC_URL: origin,
  FS_STORAGE_DIR: path.join(dataRoot, "objects"),
  FS_MIN_FREE_BYTES: "0",
  DATABASE_URL: `file:${path.join(dataRoot, "files.db")}`,
  NODE_ENV: "production",
};
const child = spawn(process.execPath, [launchEntry], {
  cwd: launchRoot,
  env: runtimeEnv,
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
let worker;
child.stdout.on("data", (chunk) => {
  logs += chunk.toString();
});
child.stderr.on("data", (chunk) => {
  logs += chunk.toString();
});

async function waitUntilReady() {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    try {
      const response = await fetch(`${origin}/healthz`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`standalone did not become ready\n${logs}`);
}

async function verifyIdleWorker() {
  const client = createClient({ url: runtimeEnv.DATABASE_URL });
  try {
    const deadline = Date.now() + 45_000;
    let firstSuccess;
    while (Date.now() < deadline) {
      if (worker.exitCode !== null) throw new Error(`worker exited\n${logs}`);
      const { rows } = await client.execute(
        "SELECT last_success_at, heartbeat_at, last_error FROM image_worker_health WHERE ready = 1",
      );
      const health = rows[0];
      if (health?.last_success_at) {
        firstSuccess ??= health.last_success_at;
        assert.equal(health.last_error, null, logs);
        assert.equal(
          health.last_success_at,
          firstSuccess,
          "idle worker ran another job child with both queues empty",
        );
        if (health.heartbeat_at > firstSuccess) return;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`missing idle worker heartbeat\n${logs}`);
  } finally {
    client.close();
  }
}

async function upload(name, mime, bytes) {
  const response = await fetch(
    `${origin}/api/files?name=${encodeURIComponent(name)}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": mime,
        "content-length": String(bytes.length),
      },
      body: bytes,
    },
  );
  const responseBody = await response.text();
  assert.equal(response.status, 201, `${responseBody}\n${logs}`);
  return JSON.parse(responseBody);
}

async function waitForReadyCard(id) {
  const imageUrl = `${origin}/og/${id}.png`;
  const readinessDeadline = Date.now() + 30_000;
  while (Date.now() < readinessDeadline) {
    if (worker?.exitCode !== null)
      throw new Error(`standalone worker exited before readiness\n${logs}`);
    try {
      const response = await fetch(imageUrl, {
        signal: AbortSignal.timeout(2_000),
      });
      assert.equal(response.status, 200, logs);
      assert.equal(response.headers.get("content-type"), "image/png");
      const card = Buffer.from(await response.arrayBuffer());
      const image = await sharp(card).metadata();
      if (image.hasAlpha === false) return { card, imageUrl, image };
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "TimeoutError"))
        throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`durable unfurl artifact did not become ready\n${logs}`);
}

async function cardFor(name, mime, bytes) {
  const metadata = await upload(name, mime, bytes);
  assert.match(metadata.id, /^[0-9A-Za-z]{7,16}$/u);
  const { card, imageUrl, image } = await waitForReadyCard(metadata.id);
  const pageResponse = await fetch(`${origin}/${metadata.id}`);
  assert.equal(pageResponse.status, 200);
  assert.match(
    pageResponse.headers.get("content-type") ?? "",
    /^text\/html\b/u,
  );
  assert.equal(pageResponse.headers.get("cache-control"), "no-store");
  const page = await pageResponse.text();
  const head = /<head>([\s\S]*?)<\/head>/u.exec(page)?.[1] ?? "";
  const value = (key) =>
    new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`, "u").exec(
      head,
    )?.[1];
  const canonical = /<link rel="canonical" href="([^"]+)">/u.exec(head)?.[1];
  assert.equal(value("og:title"), name);
  assert.equal(value("og:url"), `${origin}/${metadata.id}`);
  assert.equal(canonical, `${origin}/${metadata.id}`);
  assert.equal(value("og:image:type"), "image/png");
  assert.equal(value("og:image:width"), "1200");
  assert.equal(value("og:image:height"), "630");
  assert.equal(value("twitter:card"), "summary_large_image");
  assert.match(
    head,
    /<meta name="robots" content="index,follow,max-image-preview:large">/u,
  );
  assert.equal(value("og:image"), imageUrl);
  assert.deepEqual(
    {
      width: image.width,
      height: image.height,
      format: image.format,
      hasAlpha: image.hasAlpha,
    },
    {
      width: 1200,
      height: 630,
      format: "png",
      hasAlpha: false,
    },
    logs,
  );
  return { card, page };
}

try {
  await waitUntilReady();
  const workerEntry =
    mode === "standalone"
      ? "image-derivative-worker.cjs"
      : path.join(".next", "standalone", "image-derivative-worker.cjs");
  worker = spawn(process.execPath, [workerEntry], {
    cwd: launchRoot,
    env: runtimeEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  worker.stdout.on("data", (chunk) => {
    logs += chunk.toString();
  });
  worker.stderr.on("data", (chunk) => {
    logs += chunk.toString();
  });

  if (mode === "standalone") await verifyIdleWorker();

  const alpha = await cardFor(
    "notes.md",
    "text/markdown",
    Buffer.from("# Same heading\nAlpha body"),
  );
  const beta = await cardFor(
    "notes.md",
    "text/markdown",
    Buffer.from("# Same heading\nBravo body"),
  );
  assert.notDeepEqual(alpha.card, beta.card);
  await cardFor(
    "pixels.png",
    "image/png",
    await sharp({
      create: { width: 80, height: 60, channels: 3, background: "#d04020" },
    })
      .png()
      .toBuffer(),
  );
  await cardFor("report.pdf", "application/pdf", await pdf());
  await cardFor(
    "report.docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    await docx("Standalone document bytes"),
  );
  const videoResult = await cardFor("clip.mp4", "video/mp4", await video());
  assert.match(videoResult.page, /MP4 · [^<]+ · 00:00/u);
  const videoPixel = await sharp(videoResult.card)
    .extract({ left: 600, top: 160, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer();
  assert.ok(
    (videoPixel[2] ?? 0) > (videoPixel[0] ?? 255) + 60,
    "video poster must use blue source pixels",
  );
  const artwork = await cardFor("art.mp3", "audio/mpeg", await audio(true));
  assert.match(artwork.page, /MP3 · [^<]+ · 00:00/u);
  const artworkPixel = await sharp(artwork.card)
    .extract({ left: 200, top: 200, width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer();
  assert.ok(
    (artworkPixel[0] ?? 0) > (artworkPixel[2] ?? 255) + 60,
    "embedded artwork must use red source pixels",
  );
  const waveform = await cardFor("tone.mp3", "audio/mpeg", await audio(false));
  assert.match(waveform.page, /MP3 · [^<]+ · 00:00/u);
  assert.notDeepEqual(waveform.card, artwork.card);
  await cardFor(
    "party-🎉-heart-❤️-flag-🇺🇸-family-👨‍👩‍👧‍👦.txt",
    "text/plain",
    Buffer.from("日本語 العربية e\u0301"),
  );
  await writeFile(
    path.join(e2eRoot, "result.json"),
    JSON.stringify({ ok: true, mode, origin, cases: 9 }, null, 2),
  );
  process.stdout.write(`${mode} OG E2E passed: 9 cases at ${e2eRoot}\n`);
} finally {
  // The worker ends its own job processes when asked to stop. Killed outright,
  // it would leave them writing to the folder that is removed next.
  for (const running of [worker, child]) {
    if (!running || running.exitCode !== null || running.signalCode !== null)
      continue;
    const closed = new Promise((resolve) => running.once("close", resolve));
    running.kill("SIGTERM");
    const impatient = setTimeout(() => running.kill("SIGKILL"), 10_000);
    await closed;
    clearTimeout(impatient);
  }
  if (!requestedRoot) await rm(e2eRoot, { recursive: true, force: true });
}
