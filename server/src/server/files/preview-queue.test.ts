import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, it } from "node:test";

import { FileService } from "./service";

describe("preview queue readiness", () => {
  let directory: string;
  let service: FileService;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "preview-queue-"));
    service = await FileService.create({
      token: "synthetic-preview-token-with-sufficient-entropy",
      databaseUrl: `file:${path.join(directory, "files.db")}`,
      storageDir: path.join(directory, "objects"),
      publicUrl: "https://files.example.test",
      maxUploadBytes: 1024,
      minFreeBytes: 0,
    });
  });

  afterEach(async () => {
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });

  it("detects pending and due image jobs without claiming them and skips terminal failures", async () => {
    const queue = service.repository;
    assert.equal(await queue.hasClaimablePreviewJob(), false);
    const { id, createdAt } = await service.upload(Readable.from(["image"]), {
      name: "private.png",
      visibility: "private",
      tags: [],
      archive: null,
    });
    const now = new Date(createdAt);
    const pending = await queue.getDerivativeJob(id);
    assert.equal(await queue.hasClaimablePreviewJob(now), true);
    assert.deepEqual(await queue.getDerivativeJob(id), pending);

    await queue.claimDerivativeJob("worker", now);
    await queue.failDerivativeJob(id, "worker", "retry", 2, now);
    const retry = await queue.getDerivativeJob(id);
    assert.equal(retry?.status, "retry");
    const due = new Date(retry.availableAt);
    assert.equal(
      await queue.hasClaimablePreviewJob(new Date(due.getTime() - 1)),
      false,
    );
    assert.equal(await queue.hasClaimablePreviewJob(due), true);

    await queue.claimDerivativeJob("worker", due);
    await queue.failDerivativeJob(id, "worker", "stop", 2, due);
    const failed = await queue.getDerivativeJob(id);
    assert.equal(failed?.status, "failed");
    assert.equal(
      await queue.hasClaimablePreviewJob(new Date(failed.availableAt)),
      false,
    );
  });

  it("detects an expired unfurl lease without taking it and skips completed jobs", async () => {
    const queue = service.repository;
    const { id, createdAt } = await service.upload(Readable.from(["text"]), {
      name: "public.txt",
      visibility: "public",
      tags: [],
      archive: null,
    });
    const now = new Date(createdAt);
    assert.equal(await queue.hasClaimablePreviewJob(now), true);
    const leased = await queue.claimUnfurlArtifactJob("worker", now, 1000);
    assert.equal(await queue.hasClaimablePreviewJob(now), false);
    const expired = new Date(now.getTime() + 1000);
    assert.equal(await queue.hasClaimablePreviewJob(expired), true);
    assert.deepEqual(await queue.getUnfurlArtifactJob(id), leased);

    await queue.claimUnfurlArtifactJob("peer", expired);
    assert.equal(
      await queue.completeUnfurlArtifactJob(id, "peer", expired),
      true,
    );
    assert.equal(await queue.hasClaimablePreviewJob(expired), false);
  });
});
