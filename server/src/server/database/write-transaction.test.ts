import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import type { Client, Transaction } from "@libsql/client";

import {
  beginWriteTransaction,
  closeWriteTransaction,
  DatabaseWriteAdmissionError,
  openDatabase,
  runDatabaseWrite,
} from "./write-transaction";

describe("database connections", { skip: process.platform === "win32" }, () => {
  it("are reused after every kind of ending, with the outcome intact", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "fs-handles-"));
    const client = openDatabase(`file:${path.join(directory, "test.db")}`);
    const handles = () => readdirSync("/dev/fd").length;
    try {
      await client.executeMultiple(
        `PRAGMA journal_mode = WAL;
         CREATE TABLE parents (id INTEGER PRIMARY KEY);
         CREATE TABLE children (parent INTEGER REFERENCES parents(id));`,
      );
      const write = async (
        id: number,
        ending: "commit" | "rollback" | null,
      ) => {
        const transaction = await beginWriteTransaction(client);
        try {
          await transaction.execute({
            sql: "INSERT INTO parents VALUES (?)",
            args: [id],
          });
          const seen = await client.execute("SELECT count(*) FROM parents");
          assert.equal(
            Number(seen.rows[0]![0]),
            committed,
            "not visible early",
          );
          if (ending) await transaction[ending]();
        } finally {
          await closeWriteTransaction(client, transaction);
          assert.equal(transaction.closed, true);
        }
      };
      let committed = 0;
      await write(1_000, "rollback");
      const before = handles();
      for (let id = 1; id <= 40; id += 1) {
        await write(id, "commit");
        committed += 1;
        await write(1_000 + id, "rollback");
        await write(2_000 + id, null);
      }
      assert.ok(handles() - before < 4, `${handles() - before} left open`);
      const { rows } = await client.execute("SELECT max(id) FROM parents");
      assert.equal(Number(rows[0]![0]), 40);

      const orphan = await beginWriteTransaction(client);
      await assert.rejects(
        orphan.execute("INSERT INTO children VALUES (999)"),
        /FOREIGN KEY/u,
      );
      await closeWriteTransaction(client, orphan);
      await assert.rejects(orphan.execute("SELECT 1"), /is over/u);

      // Nothing can slip in behind a commit that is on its way.
      const late = await beginWriteTransaction(client);
      const ending = late.commit();
      await assert.rejects(
        late.execute("INSERT INTO parents VALUES (5000)"),
        /is over/u,
      );
      await ending;
      await closeWriteTransaction(client, late);

      // SQLite undoes everything by itself when the disk is full. What went
      // wrong must not be replaced by there being nothing left to undo.
      const undone = await beginWriteTransaction(client);
      await undone.execute("ROLLBACK");
      await undone.rollback();
      await closeWriteTransaction(client, undone);

      // Two at once each need a connection of their own.
      const reader = await client.transaction("read");
      await reader.execute("SELECT count(*) FROM parents");
      await write(3_000, "commit");
      const old = await reader.execute({
        sql: "SELECT count(*) FROM parents WHERE id > ?",
        args: [0],
      });
      assert.equal(Number(old.rows[0]![0]), 40);
      reader.close();
      assert.ok(handles() - before < 8);
    } finally {
      client.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("write transaction cleanup", () => {
  it("does not turn a committed mutation into a failure when replacement configuration fails", async () => {
    let closed = false;
    const transaction = {
      close() {
        closed = true;
      },
    } as unknown as Transaction;
    const client = {
      async execute() {
        throw new Error("replacement connection unavailable");
      },
    } as unknown as Client;

    await assert.doesNotReject(
      closeWriteTransaction(client, transaction, { foreignKeys: true }),
    );
    assert.equal(closed, true);
  });

  it("does not let client-side close cleanup mask the transaction outcome", async () => {
    let configured = 0;
    const transaction = {
      close() {
        throw new Error("close cleanup failed");
      },
    } as unknown as Transaction;
    const client = {
      async execute() {
        configured += 1;
        return { rows: [], columns: [], rowsAffected: 0 };
      },
    } as unknown as Client;

    await assert.doesNotReject(closeWriteTransaction(client, transaction));
    assert.equal(configured, 2);
  });
});

describe("write admission", () => {
  it("bounds queued writers by count and wait time, then recovers", async () => {
    let releaseOwner!: () => void;
    let ownerStarted!: () => void;
    const ownerGate = new Promise<void>((resolve) => {
      releaseOwner = resolve;
    });
    const started = new Promise<void>((resolve) => {
      ownerStarted = resolve;
    });
    const url = `file:admission-${crypto.randomUUID()}.db`;
    const owner = runDatabaseWrite(
      url,
      async () => {
        ownerStarted();
        await ownerGate;
      },
      { admissionTimeoutMs: 500, maxPending: 1 },
    );
    await started;

    const timedOut = runDatabaseWrite(url, async () => "never", {
      admissionTimeoutMs: 30,
      maxPending: 1,
    });
    await assert.rejects(
      runDatabaseWrite(url, async () => "overloaded", {
        admissionTimeoutMs: 30,
        maxPending: 1,
      }),
      (error: unknown) =>
        error instanceof DatabaseWriteAdmissionError &&
        error.reason === "overloaded",
    );
    await assert.rejects(
      timedOut,
      (error: unknown) =>
        error instanceof DatabaseWriteAdmissionError &&
        error.reason === "timeout",
    );

    releaseOwner();
    await owner;
    assert.equal(
      await runDatabaseWrite(url, async () => "recovered", {
        admissionTimeoutMs: 30,
        maxPending: 1,
      }),
      "recovered",
    );
  });

  it("continues admission after admitted async and synchronous failures", async () => {
    const url = `file:admission-failure-${crypto.randomUUID()}.db`;
    await assert.rejects(
      runDatabaseWrite(url, async () => {
        throw new Error("synthetic write failure");
      }),
      /synthetic write failure/u,
    );
    await assert.rejects(
      runDatabaseWrite(url, () => {
        throw new Error("synthetic synchronous failure");
      }),
      /synthetic synchronous failure/u,
    );
    assert.equal(await runDatabaseWrite(url, async () => 42), 42);
  });
});
