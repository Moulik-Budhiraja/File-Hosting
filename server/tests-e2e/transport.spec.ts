import { randomBytes } from "node:crypto";
import http from "node:http";
import { gunzipSync } from "node:zlib";

import { expect, test } from "@playwright/test";

import {
  ADMIN,
  apiContext,
  apiLoginToken,
  LEGACY_TOKEN,
  uploadFile,
} from "./helpers";

// What goes over the wire, read without a browser that would undo it. Only the
// packaged server's own entry does this, so `next start` would not show it.

interface Wire {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function ask(
  url: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<Wire> {
  return new Promise((resolve, reject) => {
    http
      .request(url, { method, headers, agent: false }, (response) => {
        const parts: Buffer[] = [];
        response.on("data", (part: Buffer) => parts.push(part));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(parts),
          }),
        );
        response.on("error", reject);
      })
      .on("error", reject)
      .end();
  });
}

const BROWSER = { "accept-encoding": "gzip, deflate, br, zstd" };
const TEXT = Buffer.from(
  "The quick brown fox jumps over the lazy dog.\n".repeat(4000),
);

test("lists and pages travel compressed, and unpack to the same answer", async ({
  baseURL,
}) => {
  for (let index = 0; index < 12; index += 1)
    await uploadFile(baseURL!, LEGACY_TOKEN, `wire-${index}.txt`, "private");
  const api = await apiContext(baseURL!);
  const token = await apiLoginToken(
    api,
    baseURL!,
    ADMIN.username,
    ADMIN.password,
  );
  await api.dispose();
  const signedIn = { cookie: `fs_session=${encodeURIComponent(token)}` };

  for (const path of ["/api/files?limit=100&name=wire-*", "/api/users"]) {
    const plain = await ask(`${baseURL}${path}`, signedIn);
    expect(plain.status, path).toBe(200);
    expect(plain.headers["content-encoding"], path).toBeUndefined();
    const packed = await ask(`${baseURL}${path}`, { ...signedIn, ...BROWSER });
    expect(packed.headers["content-encoding"], path).toBe("gzip");
    expect(packed.headers["content-type"], path).toContain("application/json");
    expect(packed.headers.vary?.toLowerCase(), path).toContain(
      "accept-encoding",
    );
    expect(gunzipSync(packed.body).toString(), path).toBe(
      plain.body.toString(),
    );
    if (path.startsWith("/api/files"))
      expect(packed.body.length).toBeLessThan(plain.body.length / 3);
  }

  const page = await ask(`${baseURL}/files`, { ...signedIn, ...BROWSER });
  expect(page.headers["content-encoding"]).toBe("gzip");
  expect(gunzipSync(page.body).toString()).toContain("wire-11.txt");
});

test("a download says how long it is and arrives byte for byte", async ({
  baseURL,
}) => {
  const random = randomBytes(300_000);
  const files = [
    { name: "wire-text.txt", bytes: TEXT, type: "text/plain" },
    {
      name: "wire-data.json",
      bytes: Buffer.from(JSON.stringify({ rows: Array(9000).fill(1) })),
      type: "application/json",
    },
    {
      name: "wire-random.bin",
      bytes: random,
      type: "application/octet-stream",
    },
    { name: "wire-empty.txt", bytes: Buffer.alloc(0), type: "text/plain" },
  ];
  for (const { name, bytes, type } of files) {
    const { id } = await uploadFile(
      baseURL!,
      LEGACY_TOKEN,
      name,
      "public",
      bytes,
      type,
    );
    for (const method of ["GET", "HEAD"]) {
      const answer = await ask(`${baseURL}/raw/${id}`, BROWSER, method);
      const label = `${method} ${name}`;
      expect(answer.status, label).toBe(200);
      expect(answer.headers["content-length"], label).toBe(
        String(bytes.length),
      );
      expect(answer.headers["content-encoding"], label).toBeUndefined();
      expect(answer.headers["transfer-encoding"], label).toBeUndefined();
      expect(answer.headers["accept-ranges"], label).toBe("bytes");
      expect(answer.headers["x-file-length"], label).toBeUndefined();
      expect(answer.headers["content-type"], label).toBe(type);
      expect(answer.headers["content-disposition"], label).toContain(name);
      if (method === "GET") expect(answer.body.equals(bytes), label).toBe(true);
    }
  }
});

test("part of a file is exactly that part, so a stopped download can go on", async ({
  baseURL,
}) => {
  const { id } = await uploadFile(
    baseURL!,
    LEGACY_TOKEN,
    "wire-ranges.txt",
    "public",
    TEXT,
  );
  const size = TEXT.length;
  for (const [range, from, to] of [
    ["bytes=0-0", 0, 0],
    ["bytes=100-4099", 100, 4099],
    [`bytes=${size - 10}-`, size - 10, size - 1],
    ["bytes=-25", size - 25, size - 1],
    [`bytes=${size - 5}-${size + 500}`, size - 5, size - 1],
  ] as const) {
    const answer = await ask(`${baseURL}/raw/${id}`, { ...BROWSER, range });
    expect(answer.status, range).toBe(206);
    expect(answer.headers["content-range"], range).toBe(
      `bytes ${from}-${to}/${size}`,
    );
    expect(answer.headers["content-length"], range).toBe(String(to - from + 1));
    expect(answer.headers["content-encoding"], range).toBeUndefined();
    expect(answer.body.equals(TEXT.subarray(from, to + 1)), range).toBe(true);
  }
  const past = await ask(`${baseURL}/raw/${id}`, {
    ...BROWSER,
    range: `bytes=${size}-`,
  });
  expect(past.status).toBe(416);
  expect(past.headers["content-range"]).toBe(`bytes */${size}`);
});

test("a browser saves the file under its own name", async ({
  page,
  baseURL,
}) => {
  const { id } = await uploadFile(
    baseURL!,
    LEGACY_TOKEN,
    "résumé & notes (final).txt",
    "public",
    TEXT,
  );
  await page.goto(`/${id}`);
  const saving = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download" }).click();
  const saved = await saving;
  expect(saved.suggestedFilename().normalize("NFC")).toBe(
    "résumé & notes (final).txt",
  );
  const parts: Buffer[] = [];
  for await (const part of await saved.createReadStream())
    parts.push(part as Buffer);
  expect(Buffer.concat(parts).equals(TEXT)).toBe(true);
});
