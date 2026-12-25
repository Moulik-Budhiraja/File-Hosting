import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  settleUnavailableTiming,
  UNAVAILABLE_TIMING_FLOOR_MS,
  unavailableImageResponse,
  unavailablePageResponse,
} from "./unavailable";

describe("generic unavailable responses", () => {
  it("uses the current configured origin rather than a baked deployment URL", async () => {
    const response = unavailablePageResponse(
      true,
      "https://configured.example.test/prefix",
    );
    const body = await response.text();
    assert.match(
      body,
      /<meta property="og:url" content="https:\/\/configured\.example\.test">/u,
    );
    assert.match(
      body,
      /<meta property="og:image" content="https:\/\/configured\.example\.test\/og\/0000000\.png">/u,
    );
    assert.doesNotMatch(body, /files\.moulik\.dev/u);
  });

  it("shows one sentence and a way to sign in, and runs nothing", async () => {
    const body = await unavailablePageResponse(true).text();
    assert.match(
      body,
      /<main><span class="mark"><\/span><h1>This link doesn't exist or you don't have access\.<\/h1><a href="\/login\?next=referrer">Sign in<\/a><\/main>/u,
    );
    assert.match(body, /prefers-color-scheme:dark/u);
    assert.doesNotMatch(body, /<script|<link rel="stylesheet"|url\(/u);
  });

  it("uses byte-identical stable headers for every unavailable class", async () => {
    const page = unavailablePageResponse(
      true,
      "https://configured.example.test",
    );
    const image = await unavailableImageResponse(true);
    assert.equal(page.headers.get("date"), "Thu, 01 Jan 1970 00:00:00 GMT");
    assert.equal(image.headers.get("date"), "Thu, 01 Jan 1970 00:00:00 GMT");
  });

  it("answers at the same moment however long the check took", async () => {
    const floor = UNAVAILABLE_TIMING_FLOOR_MS;
    const settle = async (age: number): Promise<number> => {
      const startedAt = performance.now() - age;
      await settleUnavailableTiming(startedAt);
      return performance.now() - startedAt;
    };
    // The check itself takes a fraction of a millisecond, a little longer for a
    // file that exists. The median drops rounds where the machine was busy.
    const quick = [0, 0.1, 0.4, 0.9, 1.5, 20, floor - 5];
    const rounds: number[][] = quick.map(() => []);
    for (let round = 0; round < 15; round += 1) {
      const totals = await Promise.all(quick.map(settle));
      totals.forEach((total, index) => rounds[index]!.push(total));
    }
    const medians = rounds.map(
      (totals) => totals.sort((a, b) => a - b)[totals.length >> 1]!,
    );
    assert.ok(
      Math.min(...rounds.flat()) > floor - 0.01,
      "nothing answers early",
    );
    assert.ok(
      Math.max(...medians) - Math.min(...medians) < 1,
      `medians differ: ${medians.join(", ")}`,
    );
  });

  it("rounds an overrun up to the next step instead of revealing its length", async () => {
    const floor = UNAVAILABLE_TIMING_FLOOR_MS;
    for (const age of [floor + 10, floor + 60, floor * 2 - 10]) {
      const startedAt = performance.now() - age;
      await settleUnavailableTiming(startedAt);
      const total = performance.now() - startedAt;
      assert.ok(
        total > floor * 2 - 0.01,
        `${age}ms of work answered at ${total}ms`,
      );
      assert.ok(total < floor * 3, `${age}ms of work answered at ${total}ms`);
    }
  });
});
