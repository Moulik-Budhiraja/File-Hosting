import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import type { Client, TransactionMode } from "@libsql/client";
import { PDFDocument } from "pdf-lib";

import {
  DELETE as deleteFile,
  GET as getFile,
  PATCH as patchFile,
} from "../../app/api/files/[id]/route";
import { GET as listFiles, POST as postFile } from "../../app/api/files/route";
import { GET as previewFile } from "../../app/[id]/route";
import { GET as health } from "../../app/healthz/route";
import { GET as rawFile, HEAD as headRawFile } from "../../app/raw/[id]/route";
import { isAuthorized } from "./auth";
import { AuthRepository } from "../auth/database";
import { loadConfig } from "./config";
import { decodeCursor, encodeCursor, FileRepository } from "./database";
import { AppError } from "./errors";
import { generateFileId } from "./id";
import { processNextDerivativeJob } from "./image-derivative-worker";
import { parseRangeHeader } from "./range";
import { FileService } from "./service";
import { processNextUnfurlArtifactJob } from "./unfurl-artifact-worker";
import { setFileServiceForTests } from "./singleton";
import { parseArchive, validateFilename, validateTags } from "./validation";

const TOKEN = "a-test-secret-with-enough-entropy";
const AUTHORIZATION = { authorization: `Bearer ${TOKEN}` };

function routeContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function* chunks(...values: string[]): AsyncGenerator<Uint8Array> {
  for (const value of values) yield Buffer.from(value);
}

describe("pure file helpers", () => {
  it("generates unique unbiased-looking 7-character base62 IDs", () => {
    const ids = new Set(Array.from({ length: 2_000 }, generateFileId));
    assert.equal(ids.size, 2_000);
    for (const id of ids) assert.match(id, /^[0-9A-Za-z]{7}$/u);
  });

  it("validates names, tags, and archive metadata", () => {
    assert.equal(validateFilename(" report.pdf "), "report.pdf");
    assert.deepEqual(validateTags(["Report", "report", " final "]), [
      "Report",
      "final",
    ]);
    assert.equal(parseArchive("tar.gz"), "tar.gz");
    assert.equal(parseArchive(null), null);
    assert.throws(() => validateFilename("../secret"), /path separators/u);
    assert.throws(() => validateFilename("replacement-\uFFFD.txt"), /Unicode/u);
    assert.throws(
      () => validateFilename("noncharacter-\uFFFF.txt"),
      /Unicode/u,
    );
    assert.throws(() => validateFilename("c1-\u0085.txt"), /control/u);
    assert.throws(() => validateFilename("line-\u2028.txt"), /control/u);
    assert.throws(() => validateFilename("bidi-\u202Egpj.txt"), /control/u);
    assert.throws(() => validateTags(["bad,tag"]), /cannot contain commas/u);
    assert.throws(() => parseArchive("zip"), /tar\.gz/u);
  });

  it("authenticates only an exact Bearer token", () => {
    assert.equal(
      isAuthorized(
        new Request("http://localhost", { headers: AUTHORIZATION }),
        TOKEN,
      ),
      true,
    );
    assert.equal(
      isAuthorized(
        new Request("http://localhost", {
          headers: { authorization: "Bearer wrong" },
        }),
        TOKEN,
      ),
      false,
    );
    assert.equal(isAuthorized(new Request("http://localhost"), TOKEN), false);
  });

  it("parses standard, open-ended, and suffix byte ranges", () => {
    assert.deepEqual(parseRangeHeader("bytes=2-5", 10), { start: 2, end: 5 });
    assert.deepEqual(parseRangeHeader("bytes=7-", 10), { start: 7, end: 9 });
    assert.deepEqual(parseRangeHeader("bytes=-3", 10), { start: 7, end: 9 });
    assert.equal(parseRangeHeader(null, 10), null);
    assert.throws(
      () => parseRangeHeader("bytes=11-12", 10),
      /cannot be satisfied/u,
    );
    assert.throws(
      () => parseRangeHeader("bytes=1-2,4-5", 10),
      /single byte range/u,
    );
  });

  it("round-trips opaque pagination cursors and rejects malformed values", () => {
    const cursor = { createdAt: "2026-07-11T12:00:00.000Z", id: "aB3dE5g" };
    assert.deepEqual(decodeCursor(encodeCursor(cursor)), cursor);
    assert.throws(() => decodeCursor("not-a-cursor"), /Cursor is invalid/u);
  });
});

describe("same-process repository writes", () => {
  it("serializes concurrent file and auth writes without blocking the event loop", async () => {
    const directory = await mkdtemp(
      path.join(os.tmpdir(), "fs-shared-write-queue-test-"),
    );
    const databaseUrl = `file:${path.join(directory, "shared.db")}`;
    const auth = await AuthRepository.create(databaseUrl);
    const firstFiles = await FileRepository.create(databaseUrl);
    const secondFiles = await FileRepository.create(databaseUrl);
    try {
      const admin = await auth.bootstrapAdmin({
        username: "queue.admin",
        password: "fixture-queue-admin-credential",
      });
      const temporary = await auth.createUser({
        username: "queue.temporary",
        password: "fixture-queue-temporary-credential",
        role: "member",
      });
      const temporaryExpiry = Date.parse(temporary.temporaryPasswordExpiresAt!);
      const temporaryAuthentication = await auth.authenticatePassword(
        temporary.username,
        "fixture-queue-temporary-credential",
        null,
        new Date(temporaryExpiry - 1),
      );
      const contentionExpiry = new Date(Date.now() + 200).toISOString();
      const authInternal = auth as unknown as { client: Client };
      await authInternal.client.execute({
        sql: "UPDATE users SET temporary_password_expires_at = ? WHERE id = ?",
        args: [contentionExpiry, temporary.id],
      });
      const internal = firstFiles as unknown as { client: Client };
      const originalTransaction = internal.client.transaction.bind(
        internal.client,
      );
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let signalHeld!: () => void;
      const lockHeld = new Promise<void>((resolve) => {
        signalHeld = resolve;
      });
      internal.client.transaction = async (mode?: TransactionMode) => {
        const transaction = await originalTransaction(mode);
        const originalExecute = transaction.execute.bind(transaction);
        let delayed = false;
        transaction.execute = async (statement) => {
          const result = await originalExecute(statement);
          const sql = typeof statement === "string" ? statement : statement.sql;
          if (!delayed && sql.includes("INSERT INTO files")) {
            delayed = true;
            signalHeld();
            await held;
          }
          return result;
        };
        return transaction;
      };

      const file = (id: string) => ({
        id,
        name: `${id}.txt`,
        size: 1,
        mimeType: "text/plain",
        sha256: "a".repeat(64),
        visibility: "public" as const,
        ownerId: null,
        storageKey: id,
        archive: null,
        createdAt: "2026-08-04T12:00:00.000Z",
        updatedAt: "2026-08-04T12:00:00.000Z",
      });
      const first = firstFiles.insert(file("QueueA1"), ["first"]);
      await lockHeld;

      const timerStarted = Date.now();
      const timer = new Promise<number>((resolve) =>
        setTimeout(() => resolve(Date.now() - timerStarted), 25),
      );
      const second = secondFiles.insert(file("QueueB2"), ["second"]);
      const authWrite = auth.createSession(admin.id);
      const expiredSession = auth.createSession(temporaryAuthentication);
      const expiredAssertion = assert.rejects(
        expiredSession,
        (error) =>
          error instanceof AppError &&
          error.code === "temporary_password_expired",
      );
      const timerDelay = await timer;
      assert.ok(timerDelay < 500, `event loop stalled for ${timerDelay}ms`);
      await new Promise((resolve) => setTimeout(resolve, 250));
      release();

      const [firstResult, secondResult, session] = await Promise.all([
        first,
        second,
        authWrite,
      ]);
      assert.equal(firstResult.id, "QueueA1");
      assert.equal(secondResult.id, "QueueB2");
      assert.equal((await auth.resolveSession(session.token))?.id, admin.id);
      await expiredAssertion;
      assert.equal(
        (await auth.getUser(temporary.id))?.temporaryPasswordExpiresAt,
        contentionExpiry,
      );

      const [updated, deleted] = await Promise.all([
        firstFiles.update("QueueA1", {
          visibility: "private",
          tags: { operation: "set", values: ["updated"] },
        }),
        secondFiles.delete("QueueB2"),
      ]);
      assert.equal(updated?.visibility, "private");
      assert.deepEqual(updated?.tags, ["updated"]);
      assert.equal(deleted?.id, "QueueB2");
      assert.equal(await firstFiles.get("QueueB2"), null);
    } finally {
      await firstFiles.close();
      await secondFiles.close();
      await auth.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("file service and HTTP routes", { concurrency: false }, () => {
  let directory: string;
  let service: FileService;
  let uploadedId: string;

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "fs-server-test-"));
    service = await FileService.create({
      token: TOKEN,
      databaseUrl: `file:${path.join(directory, "files.db")}`,
      storageDir: path.join(directory, "objects"),
      publicUrl: "https://files.example.test",
      maxUploadBytes: 1024,
      minFreeBytes: 0,
    });
    setFileServiceForTests(service);
  });

  after(async () => {
    setFileServiceForTests(null);
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("finds names and tags whatever the case of their letters", async () => {
    const upload = (name: string, tags: string[]) =>
      service.upload(chunks("x"), {
        name,
        tags,
        visibility: "public",
        archive: null,
        mimeType: "text/plain",
        contentLength: 1,
      });
    await upload("Été à Paris.txt", []);
    await upload("plage.txt", ["ÉTÉ"]);
    await upload("Ete.txt", []);
    const find = async (q: string) =>
      (await service.list({ q, tags: [], limit: 100 })).files
        .map((file) => file.name)
        .sort();
    for (const q of ["Été", "été", "ÉTÉ", "éTé"])
      assert.deepEqual(await find(q), ["plage.txt", "Été à Paris.txt"], q);
    for (const q of ["été à", "ÉTÉ À PARIS", "Été À p"])
      assert.deepEqual(await find(q), ["Été à Paris.txt"], q);
    assert.deepEqual(await find("été_à"), []);
    for (const name of ["İstanbul.txt", "STRAẞE.txt", "ΟΔΟΣ.txt"]) {
      await upload(name, []);
      assert.deepEqual(await find(name), [name]);
    }
  });

  it("streams an upload, hashes it, stores tags, and atomically persists bytes", async () => {
    const file = await service.upload(chunks("hello ", "world"), {
      name: "hello.txt",
      tags: ["greeting", "text"],
      visibility: "public",
      archive: null,
      mimeType: "text/plain; charset=utf-8",
      contentLength: 11,
    });
    assert.match(file.id, /^[0-9A-Za-z]{7}$/u);
    assert.equal(file.size, 11);
    assert.equal(file.mimeType, "text/plain");
    assert.equal(
      file.sha256,
      createHash("sha256").update("hello world").digest("hex"),
    );
    assert.deepEqual(file.tags, ["greeting", "text"]);
    assert.equal(
      await readFile(service.storagePath(file), "utf8"),
      "hello world",
    );
    assert.equal(service.toMetadata(file).archive, null);
    await assert.rejects(
      readdir(path.join(service.config.storageDir, ".unfurl-artifacts")),
      { code: "ENOENT" },
    );
    assert.equal(
      (await service.repository.getUnfurlArtifactJob(file.id))?.status,
      "pending",
    );
  });

  it("filters by query, glob, AND tags, visibility, and cursor", async () => {
    await service.upload(chunks("one"), {
      name: "report-one.pdf",
      tags: ["report", "finance"],
      visibility: "public",
      archive: null,
      mimeType: "application/pdf",
      contentLength: 3,
    });
    await new Promise((resolve) => setTimeout(resolve, 2));
    await service.upload(chunks("two"), {
      name: "report-two.pdf",
      tags: ["report", "engineering"],
      visibility: "private",
      archive: null,
      mimeType: "application/pdf",
      contentLength: 3,
    });
    await service.upload(chunks("archive"), {
      name: "release.tar.gz",
      tags: ["release"],
      visibility: "protected",
      archive: "tar.gz",
      mimeType: "application/gzip",
      contentLength: 7,
    });

    const byGlob = await service.list({
      name: "report-*.pdf",
      tags: [],
      limit: 100,
    });
    assert.equal(byGlob.files.length, 2);
    const byAndTags = await service.list({
      tags: ["report", "finance"],
      limit: 100,
    });
    assert.deepEqual(
      byAndTags.files.map((file) => file.name),
      ["report-one.pdf"],
    );
    const byQuery = await service.list({
      q: "engineering",
      tags: [],
      limit: 100,
    });
    assert.deepEqual(
      byQuery.files.map((file) => file.name),
      ["report-two.pdf"],
    );
    const privateOnly = await service.list({
      tags: [],
      visibility: "private",
      limit: 100,
    });
    assert.deepEqual(
      privateOnly.files.map((file) => file.name),
      ["report-two.pdf"],
    );
    const archivedOnly = await service.list({
      tags: [],
      archive: "tar.gz",
      limit: 100,
    });
    assert.deepEqual(
      archivedOnly.files.map((file) => file.name),
      ["release.tar.gz"],
    );
    const notArchived = await service.list({
      tags: [],
      archive: "none",
      limit: 100,
    });
    assert.ok(notArchived.files.every((file) => file.archive === null));

    const firstPage = await service.list({ tags: [], limit: 1 });
    assert.equal(firstPage.files.length, 1);
    assert.ok(firstPage.nextCursor);
    const secondPage = await service.list({
      tags: [],
      limit: 10,
      cursor: decodeCursor(firstPage.nextCursor),
    });
    assert.ok(secondPage.files.length >= 2);
    assert.notEqual(secondPage.files[0]?.id, firstPage.files[0]?.id);
  });

  it("finds a Mac screenshot by its time, typed with an ordinary space", async () => {
    // macOS puts U+202F before PM.
    const name = "Screenshot 2026-12-25 at 3.04.05\u202fPM.png";
    await service.upload(chunks("picture"), {
      name,
      tags: [],
      visibility: "private",
      archive: null,
      mimeType: "image/png",
      contentLength: 7,
    });
    for (const q of ["3.04.05 PM", "3.04.05\u202fpm", "05\u00a0PM"]) {
      const found = await service.list({ q, tags: [], limit: 100 });
      assert.deepEqual(
        found.files.map((file) => file.name),
        [name],
        JSON.stringify(q),
      );
    }
    const other = await service.list({ q: "3.04.05PM", tags: [], limit: 100 });
    assert.equal(other.files.length, 0);
  });

  it("applies add, remove, and set tag operations with visibility changes", async () => {
    const original = await service.upload(chunks("tags"), {
      name: "tags.txt",
      tags: ["one"],
      visibility: "public",
      archive: null,
      contentLength: 4,
    });
    const added = await service.update(original.id, {
      visibility: "private",
      tags: { operation: "add", values: ["two"] },
    });
    assert.equal(added?.visibility, "private");
    assert.deepEqual(added?.tags, ["one", "two"]);
    const removed = await service.update(original.id, {
      tags: { operation: "remove", values: ["one"] },
    });
    assert.deepEqual(removed?.tags, ["two"]);
    const replaced = await service.update(original.id, {
      tags: { operation: "set", values: ["final"] },
    });
    assert.deepEqual(replaced?.tags, ["final"]);
  });

  it("rejects a streamed upload when finalize authorization is revoked", async () => {
    await assert.rejects(
      service.upload(chunks("revoked"), {
        name: "revoked-upload.txt",
        tags: [],
        visibility: "private",
        archive: null,
        mimeType: "text/plain",
        contentLength: 7,
        authorizeFinalize: () => {
          throw new AppError(401, "invalid_token", "Credential was revoked");
        },
      }),
      (error: unknown) =>
        error instanceof AppError && error.code === "invalid_token",
    );
  });

  it("rejects oversized streams and removes partial files", async () => {
    await assert.rejects(
      service.upload(chunks("x".repeat(1025)), {
        name: "large.bin",
        tags: [],
        visibility: "public",
        archive: null,
      }),
      /maximum size/u,
    );
    const tempEntries = await (
      await import("node:fs/promises")
    ).readdir(service.tempDir);
    assert.deepEqual(tempEntries, []);
  });

  it("requires auth for the API and returns the stable error envelope", async () => {
    const response = await listFiles(new Request("http://localhost/api/files"));
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.deepEqual(await response.json(), {
      error: {
        code: "unauthorized",
        message: "A valid bearer token is required",
      },
    });
  });

  it("uses the canonical deploy origin in upload metadata and Location", async (t) => {
    const previousPublicUrl = service.config.publicUrl;
    service.config.publicUrl = loadConfig({
      NODE_ENV: "test",
      FS_TOKEN: TOKEN,
      FS_PUBLIC_URL: "HtTpS://FILES.Example.Test:443/",
    }).publicUrl;
    t.after(() => {
      service.config.publicUrl = previousPublicUrl;
    });
    const response = await postFile(
      new Request(
        "http://localhost/api/files?name=unsafe.html&tag=web&tag=sample&archive=tar.gz",
        {
          method: "POST",
          headers: { ...AUTHORIZATION, "content-type": "text/html" },
          body: "<script>alert('no')</script><b>hello</b>",
        },
      ),
    );
    assert.equal(response.status, 201);
    const metadata = (await response.json()) as {
      id: string;
      archive: string;
      preview_url: string;
    };
    uploadedId = metadata.id;
    assert.equal(metadata.archive, "tar.gz");
    assert.equal(
      metadata.preview_url,
      `https://files.example.test/${uploadedId}`,
    );
    assert.equal(response.headers.get("location"), metadata.preview_url);

    const getResponse = await getFile(
      new Request(`http://localhost/api/files/${uploadedId}`, {
        headers: AUTHORIZATION,
      }),
      routeContext(uploadedId),
    );
    assert.equal(getResponse.status, 200);
    assert.deepEqual(((await getResponse.json()) as { tags: string[] }).tags, [
      "sample",
      "web",
    ]);

    const listResponse = await listFiles(
      new Request("http://localhost/api/files?name=*.html&tag=web&limit=5", {
        headers: AUTHORIZATION,
      }),
    );
    assert.equal(listResponse.status, 200);
    const list = (await listResponse.json()) as {
      items: Array<{ id: string }>;
      next_cursor: string | null;
    };
    assert.ok(list.items.some((item) => item.id === uploadedId));
  });

  it("renders HTML and SVG as escaped source instead of executing it", async () => {
    const response = await previewFile(
      new Request(`http://localhost/${uploadedId}`),
      routeContext(uploadedId),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const html = await response.text();
    assert.match(html, /&lt;script&gt;alert\(&#39;no&#39;\)&lt;\/script&gt;/u);
    assert.doesNotMatch(html, /<script>alert/u);
  });

  it("renders Markdown semantically with defensive preview response headers", async () => {
    const markdown = await service.upload(
      chunks(
        "# Safe reader\n\n[link](https://example.test)\n\n<script>alert(1)</script>",
      ),
      {
        name: "reader.md",
        tags: ["markdown"],
        visibility: "public",
        archive: null,
        mimeType: "text/markdown",
      },
    );
    const response = await previewFile(
      new Request(`http://localhost/${markdown.id}`),
      routeContext(markdown.id),
    );
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("content-type"),
      "text/html; charset=utf-8",
    );
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    const csp = response.headers.get("content-security-policy") ?? "";
    assert.match(csp, /default-src 'none'/u);
    assert.match(csp, /frame-ancestors 'none'/u);
    assert.doesNotMatch(csp, /script-src|unsafe-eval/u);
    const html = await response.text();
    assert.match(html, /<h1>Safe reader<\/h1>/u);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
    assert.doesNotMatch(html, /<script>alert/u);
  });

  it("permits the inline PDF raster in CSP while forbidding obsolete frames", async () => {
    const document = await PDFDocument.create();
    document.addPage([612, 792]);
    const bytes = await document.save({ useObjectStreams: false });
    async function* pdfBytes(): AsyncGenerator<Uint8Array> {
      yield bytes;
    }
    const pdf = await service.upload(pdfBytes(), {
      name: "responsive-report.pdf",
      tags: ["responsive"],
      visibility: "public",
      archive: null,
      mimeType: "application/pdf",
      contentLength: bytes.length,
    });
    let unfurlReady = false;
    for (let attempt = 0; attempt < 3 && !unfurlReady; attempt += 1) {
      assert.equal(
        await processNextUnfurlArtifactJob(
          service,
          `pdf-preview-test-worker-${attempt}`,
          { onlyFileId: pdf.id },
        ),
        true,
      );
      const job = await service.repository.getUnfurlArtifactJob(pdf.id);
      unfurlReady = job?.status === "complete";
      if (!unfurlReady)
        assert.equal(
          await service.repository.requeueUnfurlArtifactJob(pdf.id),
          true,
          job?.lastError ?? undefined,
        );
    }
    assert.equal(unfurlReady, true);
    const response = await previewFile(
      new Request(`http://localhost/${pdf.id}`),
      routeContext(pdf.id),
    );
    assert.equal(response.status, 200);
    const csp = response.headers.get("content-security-policy") ?? "";
    assert.match(csp, /img-src 'self' data:/u);
    assert.doesNotMatch(csp, /frame-src/u);
    const html = await response.text();
    assert.match(
      html,
      /class="pdf-page-preview"[^>]+src="data:image\/png;base64,/u,
    );

    while (!(await service.getDerivative(pdf.id, "standard")))
      assert.equal(
        await processNextDerivativeJob(service, "pdf-share-page-worker"),
        true,
      );
    await service.update(pdf.id, { visibility: "private" });
    const stored = await previewFile(
      new Request(`http://localhost/${pdf.id}`, { headers: AUTHORIZATION }),
      routeContext(pdf.id),
    );
    const storedHtml = await stored.text();
    assert.match(
      storedHtml,
      new RegExp(
        `href="/raw/${pdf.id}"><img class="pdf-page-preview" src="/raw/${pdf.id}/standard"`,
        "u",
      ),
    );
    assert.doesNotMatch(storedHtml, /data:image/u);
  });

  it("serves raw bytes, byte ranges, HEAD, security headers, and no-store caching", async () => {
    const full = await rawFile(
      new Request(`http://localhost/raw/${uploadedId}`),
      routeContext(uploadedId),
    );
    assert.equal(full.status, 200);
    assert.equal(full.headers.get("content-type"), "text/html");
    assert.equal(full.headers.get("cache-control"), "no-store");
    assert.match(full.headers.get("content-security-policy") ?? "", /sandbox/u);
    assert.equal(await full.text(), "<script>alert('no')</script><b>hello</b>");

    const partial = await rawFile(
      new Request(`http://localhost/raw/${uploadedId}`, {
        headers: { range: "bytes=0-7" },
      }),
      routeContext(uploadedId),
    );
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), "bytes 0-7/40");
    assert.equal(await partial.text(), "<script>");

    const head = await headRawFile(
      new Request(`http://localhost/raw/${uploadedId}`, { method: "HEAD" }),
      routeContext(uploadedId),
    );
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");

    const invalid = await rawFile(
      new Request(`http://localhost/raw/${uploadedId}`, {
        headers: { range: "bytes=999-" },
      }),
      routeContext(uploadedId),
    );
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("content-range"), "bytes */40");
  });

  it("allows only exact-metadata PDFs in same-origin preview frames", async () => {
    const pdf = await service.upload(chunks("%PDF-1.4\n%%EOF\n"), {
      name: "deceptive.html",
      tags: [],
      visibility: "public",
      archive: null,
      mimeType: "application/pdf",
    });
    const html = await service.upload(
      chunks("<script>top.location='/files'</script>"),
      {
        name: "deceptive.pdf",
        tags: [],
        visibility: "public",
        archive: null,
        mimeType: "text/html",
      },
    );

    const pdfResponse = await rawFile(
      new Request(`http://localhost/raw/${pdf.id}`),
      routeContext(pdf.id),
    );
    assert.equal(pdfResponse.headers.get("content-type"), "application/pdf");
    assert.equal(
      pdfResponse.headers.get("content-security-policy"),
      "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
    );
    assert.equal(pdfResponse.headers.get("referrer-policy"), "no-referrer");
    assert.equal(pdfResponse.headers.get("x-content-type-options"), "nosniff");

    const htmlResponse = await rawFile(
      new Request(`http://localhost/raw/${html.id}`),
      routeContext(html.id),
    );
    assert.equal(htmlResponse.headers.get("content-type"), "text/html");
    assert.equal(
      htmlResponse.headers.get("content-security-policy"),
      "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
  });

  it("sandboxes every raw response including browser-active XML families", async () => {
    for (const [name, mimeType, body] of [
      [
        "payload.xhtml",
        "application/xhtml+xml",
        "<script>top.location='/api/auth/me'</script>",
      ],
      [
        "payload.xml",
        "application/xml",
        "<?xml-stylesheet href='/raw/other' type='text/xsl'?><root/>",
      ],
      [
        "payload.atom",
        "application/atom+xml",
        "<feed xmlns='http://www.w3.org/2005/Atom'/>",
      ],
      ["payload.txt", "text/plain", "inert"],
    ] as const) {
      const file = await service.upload(chunks(body), {
        name,
        tags: [],
        visibility: "public",
        archive: null,
        mimeType,
      });
      const response = await rawFile(
        new Request(`http://localhost/raw/${file.id}`),
        routeContext(file.id),
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), mimeType);
      assert.equal(
        response.headers.get("content-security-policy"),
        "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      );
      assert.equal(await response.text(), body);
    }
  });

  it("rejects oversized file PATCH bodies before parsing", async () => {
    const file = await service.upload(chunks("bounded"), {
      name: "bounded-patch.txt",
      tags: [],
      visibility: "public",
      archive: null,
      mimeType: "text/plain",
      contentLength: 7,
    });
    const response = await patchFile(
      new Request(`http://localhost/api/files/${file.id}`, {
        method: "PATCH",
        headers: { ...AUTHORIZATION, "content-type": "application/json" },
        body: JSON.stringify({ payload: "x".repeat(65_536) }),
      }),
      routeContext(file.id),
    );
    assert.equal(response.status, 413);
  });

  it("makes private files indistinguishable from missing files without auth", async () => {
    const patchResponse = await patchFile(
      new Request(`http://localhost/api/files/${uploadedId}`, {
        method: "PATCH",
        headers: { ...AUTHORIZATION, "content-type": "application/json" },
        body: JSON.stringify({
          visibility: "private",
          tags: { operation: "set", values: ["secret"] },
        }),
      }),
      routeContext(uploadedId),
    );
    assert.equal(patchResponse.status, 200);
    assert.equal(
      ((await patchResponse.json()) as { visibility: string }).visibility,
      "private",
    );

    const hidden = await rawFile(
      new Request(`http://localhost/raw/${uploadedId}`),
      routeContext(uploadedId),
    );
    const missing = await rawFile(
      new Request("http://localhost/raw/0000000"),
      routeContext("0000000"),
    );
    assert.equal(hidden.status, 404);
    assert.equal(missing.status, 404);
    assert.deepEqual(await hidden.json(), await missing.json());

    const hiddenPreview = await previewFile(
      new Request(`http://localhost/${uploadedId}`),
      routeContext(uploadedId),
    );
    const missingPreview = await previewFile(
      new Request("http://localhost/0000000"),
      routeContext("0000000"),
    );
    assert.equal(hiddenPreview.status, 200);
    assert.equal(missingPreview.status, 200);
    assert.deepEqual(
      Object.fromEntries(hiddenPreview.headers),
      Object.fromEntries(missingPreview.headers),
    );
    const hiddenPreviewBytes = Buffer.from(await hiddenPreview.arrayBuffer());
    const missingPreviewBytes = Buffer.from(await missingPreview.arrayBuffer());
    assert.deepEqual(hiddenPreviewBytes, missingPreviewBytes);
    assert.equal(
      hiddenPreview.headers.get("content-length"),
      String(hiddenPreviewBytes.length),
    );
    assert.match(
      hiddenPreview.headers.get("content-type") ?? "",
      /^text\/html;/u,
    );
    const unavailableHtml = hiddenPreviewBytes.toString("utf8");
    assert.match(unavailableHtml, /File unavailable/u);
    assert.match(unavailableHtml, /Preview unavailable/u);
    assert.doesNotMatch(
      unavailableHtml,
      new RegExp(`${uploadedId}|secret|text/plain`, "iu"),
    );

    const authenticated = await rawFile(
      new Request(`http://localhost/raw/${uploadedId}`, {
        headers: AUTHORIZATION,
      }),
      routeContext(uploadedId),
    );
    assert.equal(authenticated.status, 200);
  });

  it("enforces ownership, protected visibility, IDOR hiding, and pre-pagination filtering", async () => {
    const owner = await service.auth.createUser({
      username: "file.owner",
      password: "a sufficiently long owner password",
      role: "member",
    });
    const other = await service.auth.createUser({
      username: "file.other",
      password: "a sufficiently long other password",
      role: "member",
    });
    const ownerKey = await service.auth.createApiKey(owner.id, "owner-test");
    const otherKey = await service.auth.createApiKey(other.id, "other-test");
    const ownerAuth = { authorization: `Bearer ${ownerKey.secret}` };
    const otherAuth = { authorization: `Bearer ${otherKey.secret}` };
    const ownerSession = await service.auth.createSession(owner.id);
    const csrfRejected = await postFile(
      new Request("http://localhost/api/files?name=csrf.txt", {
        method: "POST",
        headers: {
          cookie: `__Host-fs_session=${ownerSession.token}`,
          origin: "https://evil.example",
        },
        body: "blocked",
      }),
    );
    assert.equal(csrfRejected.status, 403);

    const privateUpload = await postFile(
      new Request(
        "http://localhost/api/files?name=owned.txt&visibility=private",
        {
          method: "POST",
          headers: ownerAuth,
          body: "owned",
        },
      ),
    );
    assert.equal(privateUpload.status, 201);
    const privateMetadata = (await privateUpload.json()) as {
      id: string;
      owner_id: string | null;
    };
    const privateId = privateMetadata.id;
    assert.equal(privateMetadata.owner_id, owner.id);
    assert.equal((await service.get(privateId))?.ownerId, owner.id);

    const memberTransfer = await patchFile(
      new Request(`http://localhost/api/files/${privateId}`, {
        method: "PATCH",
        headers: { ...ownerAuth, "content-type": "application/json" },
        body: JSON.stringify({ owner_id: other.id }),
      }),
      routeContext(privateId),
    );
    assert.equal(memberTransfer.status, 403);

    const adminTransfer = await patchFile(
      new Request(`http://localhost/api/files/${privateId}`, {
        method: "PATCH",
        headers: { ...AUTHORIZATION, "content-type": "application/json" },
        body: JSON.stringify({ owner_id: other.id }),
      }),
      routeContext(privateId),
    );
    assert.equal(adminTransfer.status, 200);
    assert.equal(
      ((await adminTransfer.json()) as { owner_id: string }).owner_id,
      other.id,
    );
    assert.equal((await service.get(privateId))?.ownerId, other.id);

    const transferBack = await patchFile(
      new Request(`http://localhost/api/files/${privateId}`, {
        method: "PATCH",
        headers: { ...AUTHORIZATION, "content-type": "application/json" },
        body: JSON.stringify({ owner_id: owner.id }),
      }),
      routeContext(privateId),
    );
    assert.equal(transferBack.status, 200);

    const protectedUpload = await postFile(
      new Request(
        "http://localhost/api/files?name=shared.txt&visibility=protected",
        {
          method: "POST",
          headers: ownerAuth,
          body: "shared",
        },
      ),
    );
    assert.equal(protectedUpload.status, 201);
    const protectedId = ((await protectedUpload.json()) as { id: string }).id;
    assert.equal(
      (
        await rawFile(
          new Request(`http://localhost/raw/${protectedId}`, {
            headers: otherAuth,
          }),
          routeContext(protectedId),
        )
      ).status,
      200,
    );
    assert.equal(
      (
        await rawFile(
          new Request(`http://localhost/raw/${protectedId}`),
          routeContext(protectedId),
        )
      ).status,
      404,
    );

    for (const action of [
      () =>
        getFile(
          new Request(`http://localhost/api/files/${privateId}`, {
            headers: otherAuth,
          }),
          routeContext(privateId),
        ),
      () =>
        patchFile(
          new Request(`http://localhost/api/files/${privateId}`, {
            method: "PATCH",
            headers: { ...otherAuth, "content-type": "application/json" },
            body: JSON.stringify({ visibility: "public" }),
          }),
          routeContext(privateId),
        ),
      () =>
        deleteFile(
          new Request(`http://localhost/api/files/${privateId}`, {
            method: "DELETE",
            headers: otherAuth,
          }),
          routeContext(privateId),
        ),
    ]) {
      assert.equal((await action()).status, 404);
    }

    const page = await listFiles(
      new Request("http://localhost/api/files?limit=1", { headers: otherAuth }),
    );
    assert.equal(page.status, 200);
    const body = (await page.json()) as {
      items: Array<{ id: string }>;
      next_cursor: string | null;
    };
    assert.equal(
      body.items.some((item) => item.id === privateId),
      false,
    );
  });

  it("serves one unavailable page with exact status/body indistinguishability", async () => {
    // Upload a private file owned by a real user; anonymous and
    // unauthorized-member previews must be byte-identical to a missing id.
    const denialOwner = await service.auth.createUser({
      username: "denial.owner",
      password: "a sufficiently long owner password",
      role: "member",
    });
    const outsider = await service.auth.createUser({
      username: "denial.outsider",
      password: "a sufficiently long outsider password",
      role: "member",
    });
    const outsiderKey = await service.auth.createApiKey(outsider.id, "probe");
    const hiddenFile = await service.upload(chunks("secret"), {
      name: "denial.txt",
      tags: [],
      visibility: "private",
      archive: null,
      ownerId: denialOwner.id,
    });

    const anonymousPrivate = await previewFile(
      new Request(`http://localhost/${hiddenFile.id}`),
      routeContext(hiddenFile.id),
    );
    const anonymousMissing = await previewFile(
      new Request("http://localhost/0000000"),
      routeContext("0000000"),
    );
    const memberPrivate = await previewFile(
      new Request(`http://localhost/${hiddenFile.id}`, {
        headers: { authorization: `Bearer ${outsiderKey.secret}` },
      }),
      routeContext(hiddenFile.id),
    );

    for (const response of [
      anonymousPrivate,
      anonymousMissing,
      memberPrivate,
    ]) {
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /text\/html/u);
    }
    const bodies = await Promise.all(
      [anonymousPrivate, anonymousMissing, memberPrivate].map((response) =>
        response.text(),
      ),
    );
    assert.equal(bodies[0], bodies[1]);
    assert.equal(bodies[0], bodies[2]);
    assert.match(bodies[0]!, /doesn't exist or you don't have access/u);
    // The page carries the same defensive headers as previews.
    assert.equal(
      anonymousMissing.headers.get("x-content-type-options"),
      "nosniff",
    );
    assert.equal(
      anonymousMissing.headers.get("referrer-policy"),
      "same-origin",
    );
    assert.match(
      anonymousMissing.headers.get("content-security-policy") ?? "",
      /frame-ancestors 'none'/u,
    );
  });

  it("filters by owner in SQL before cursor pagination", async () => {
    const scopeOwner = await service.auth.createUser({
      username: "scope.owner",
      password: "a sufficiently long owner password",
      role: "member",
    });
    const scopeOther = await service.auth.createUser({
      username: "scope.other",
      password: "a sufficiently long other password",
      role: "member",
    });
    // The owner's single file is older than a full page of other-owned
    // files — a client-side page filter would falsely report empty.
    const owned = await service.upload(chunks("owned"), {
      name: "scope-owned.txt",
      tags: [],
      visibility: "public",
      archive: null,
      ownerId: scopeOwner.id,
    });
    for (let index = 0; index < 6; index += 1) {
      await service.upload(chunks(`noise-${index}`), {
        name: `scope-noise-${index}.txt`,
        tags: [],
        visibility: "public",
        archive: null,
        ownerId: scopeOther.id,
      });
    }

    // Repository level: the owner predicate applies before LIMIT.
    const page = await service.list({
      tags: [],
      limit: 2,
      owner: scopeOwner.id,
      access: { role: "member", userId: scopeOwner.id },
    });
    assert.equal(page.files.length, 1);
    assert.equal(page.files[0]!.id, owned.id);
    assert.equal(page.nextCursor, null);

    // Route level: owner=me scopes to the caller before pagination.
    const ownerKey = await service.auth.createApiKey(scopeOwner.id, "scope");
    const response = await listFiles(
      new Request("http://localhost/api/files?owner=me&limit=2", {
        headers: { authorization: `Bearer ${ownerKey.secret}` },
      }),
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      items: Array<{ id: string }>;
      next_cursor: string | null;
    };
    assert.deepEqual(
      body.items.map((item) => item.id),
      [owned.id],
    );
    assert.equal(body.next_cursor, null);

    // Unsupported owner values are rejected, not silently ignored.
    const invalid = await listFiles(
      new Request("http://localhost/api/files?owner=someone-else", {
        headers: { authorization: `Bearer ${ownerKey.secret}` },
      }),
    );
    assert.equal(invalid.status, 400);

    // The legacy service credential has no user identity for owner=me.
    const legacy = await listFiles(
      new Request("http://localhost/api/files?owner=me", {
        headers: { authorization: `Bearer ${TOKEN}` },
      }),
    );
    assert.equal(legacy.status, 400);
  });

  it("reports health, deletes metadata and bytes, then returns 404", async () => {
    const healthResponse = await health();
    assert.equal(healthResponse.status, 200);
    assert.equal(
      ((await healthResponse.json()) as { status: string }).status,
      "ok",
    );

    const existing = await service.get(uploadedId);
    assert.ok(existing);
    const storedPath = service.storagePath(existing);
    await stat(storedPath);

    const response = await deleteFile(
      new Request(`http://localhost/api/files/${uploadedId}`, {
        method: "DELETE",
        headers: AUTHORIZATION,
      }),
      routeContext(uploadedId),
    );
    assert.equal(response.status, 204);
    await assert.rejects(stat(storedPath), { code: "ENOENT" });

    const gone = await getFile(
      new Request(`http://localhost/api/files/${uploadedId}`, {
        headers: AUTHORIZATION,
      }),
      routeContext(uploadedId),
    );
    assert.equal(gone.status, 404);
  });

  it("cleans stale interrupted uploads but leaves fresh partial files alone", async () => {
    const stale = path.join(service.tempDir, "stale.part");
    const fresh = path.join(service.tempDir, "fresh.part");
    await writeFile(stale, "old");
    await writeFile(fresh, "new");
    const oldDate = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await (await import("node:fs/promises")).utimes(stale, oldDate, oldDate);
    await service.cleanupTemporaryFiles();
    await assert.rejects(stat(stale), { code: "ENOENT" });
    await stat(fresh);
    await rm(fresh);
  });
});
