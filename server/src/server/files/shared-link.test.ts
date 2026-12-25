import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

import sharp from "sharp";

import { GET, HEAD } from "../../app/[id]/route";
import { processNextDerivativeJob } from "./image-derivative-worker";
import { FileService } from "./service";
import { setFileServiceForTests } from "./singleton";
import type { StoredFile, Visibility } from "./types";
import { UNAVAILABLE_TIMING_FLOOR_MS } from "./unavailable";

const ORIGIN = "https://files.example.test";
const TOKEN = "synthetic-test-token-with-enough-entropy";

interface Snapshot {
  status: number;
  headers: Array<[string, string]>;
  html: string;
}

/** The scripts in a page, which its policy has to allow one by one. */
function scriptsIn(html: string): string[] {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map(
    ([, script]) => script!,
  );
}

function sourceOf(script: string): string {
  return `'sha256-${createHash("sha256").update(script).digest("base64")}'`;
}

function policyOf({ headers }: Snapshot): Map<string, string> {
  const policy = new Map(headers).get("content-security-policy")!;
  return new Map(
    policy.split("; ").map((directive) => {
      const at = directive.indexOf(" ");
      return [directive.slice(0, at), directive.slice(at + 1)];
    }),
  );
}

describe("shared links", { concurrency: false }, () => {
  let directory: string;
  let service: FileService;
  let owner: string;
  let ownerId: string;
  let member: string;
  let afterPicture: StoredFile;
  let beforePicture: StoredFile;

  async function upload(
    contents: string | Buffer,
    name: string,
    mimeType: string,
    visibility: Visibility = "public",
  ): Promise<StoredFile> {
    return service.upload(
      (async function* () {
        yield Buffer.from(contents);
      })(),
      { name, mimeType, visibility, tags: [], archive: null, ownerId },
    );
  }

  async function picture(
    name: string,
    {
      width = 400,
      height = 250,
      visibility = "public" as Visibility,
      background = "#2f8f6b",
    } = {},
  ): Promise<StoredFile> {
    const contents = await sharp({
      create: { width, height, channels: 3, background },
    })
      .png()
      .toBuffer();
    return upload(contents, name, "image/png", visibility);
  }

  async function signIn(
    username: string,
    role: "admin" | "member",
  ): Promise<{ id: string; cookie: string }> {
    const user = await service.auth.createUser({
      username,
      password: `a long enough password for ${username}`,
      role,
    });
    const session = await service.auth.createSession(user.id);
    return { id: user.id, cookie: `__Host-fs_session=${session.token}` };
  }

  function requestFor(
    address: string,
    headers: Record<string, string> = {},
    method = "GET",
  ): [Request, { params: Promise<{ id: string }> }] {
    const url = new URL(address, ORIGIN);
    return [
      new Request(url, { headers, method }),
      { params: Promise.resolve({ id: url.pathname.slice(1) }) },
    ];
  }

  async function open(
    address: string,
    headers?: Record<string, string>,
  ): Promise<Snapshot> {
    const response = await GET(...requestFor(address, headers));
    return {
      status: response.status,
      headers: [...response.headers.entries()],
      html: await response.text(),
    };
  }

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "fs-shared-link-test-"));
    service = await FileService.create({
      token: TOKEN,
      databaseUrl: `file:${path.join(directory, "files.db")}`,
      storageDir: path.join(directory, "objects"),
      publicUrl: ORIGIN,
      maxUploadBytes: 1024 * 1024,
      minFreeBytes: 0,
    });
    setFileServiceForTests(service);
    ({ id: ownerId, cookie: owner } = await signIn("owner", "member"));
    ({ cookie: member } = await signIn("someone-else", "member"));
    afterPicture = await picture("after-garden-light.png");
    beforePicture = await picture("before-garden-light.png", {
      background: "#8f2f2f",
    });
  });

  after(async () => {
    setFileServiceForTests(null);
    await service.close();
    await rm(directory, { recursive: true, force: true });
  });

  describe("with a second picture to compare", () => {
    it("lays both in one frame, and still shows the newer one without a script", async () => {
      const page = await open(`/${afterPicture.id}?before=${beforePicture.id}`);
      const frame =
        /<div class="fit pair"[^>]*>([\s\S]*?)<\/div><\/div><\/main>/u.exec(
          page.html,
        )![1]!;
      assert.match(
        frame,
        new RegExp(
          `^<a class="after" href="/raw/${afterPicture.id}"><img src="/raw/${afterPicture.id}" alt="after-garden-light\\.png" width="400" height="250"[^>]*></a><a class="before" hidden href="/raw/${beforePicture.id}"><img src="/raw/${beforePicture.id}" alt="Before" `,
          "u",
        ),
      );
      assert.match(frame, /<div class="wipe" hidden>/u);
      assert.match(
        frame,
        /role="slider" tabindex="0" aria-label="How much of the picture is from before" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"/u,
      );
      assert.match(
        page.html,
        /<div class="sides" role="group" aria-label="Before and after" hidden><button type="button" value="before"[^>]*>Before<\/button><button type="button" value="compare"[^>]*aria-pressed="true">Compare<\/button><button type="button" value="after"[^>]*>After<\/button><\/div>/u,
      );
    });

    it("goes by what both are of, and otherwise is about the first file alone", async () => {
      const plain = await open(`/${afterPicture.id}`);
      const both = await open(`/${afterPicture.id}?before=${beforePicture.id}`);
      const head = (html: string) => html.slice(0, html.indexOf("<style>"));
      assert.match(head(both.html), /og:image/u);
      assert.equal(head(both.html), head(plain.html));
      for (const said of [
        beforePicture.name,
        "before-garden",
        beforePicture.sha256,
      ])
        assert.ok(!both.html.includes(said), said);
      assert.match(both.html, /<title>after-garden-light\.png<\/title>/u);
      assert.match(
        both.html,
        /<h1 class="file-title" dir="auto" title="garden">garden<\/h1>\s*<\/div>/u,
      );
      assert.match(
        both.html,
        /<dl class="facts"><dt>Name<\/dt><dd><span dir="auto">after-garden-light\.png<\/span><\/dd>/u,
      );
      assert.match(
        plain.html,
        /title="after-garden-light\.png">[\s\S]*?<span class="file-size">/u,
      );
      assert.match(
        both.html,
        new RegExp(
          `href="/raw/${afterPicture.id}" download="after-garden-light\\.png"`,
          "u",
        ),
      );
    });

    it("allows its own script by digest, and no other", async () => {
      const both = await open(`/${afterPicture.id}?before=${beforePicture.id}`);
      const scripts = scriptsIn(both.html);
      assert.equal(scripts.length, 1);
      const policy = policyOf(both);
      assert.equal(policy.get("script-src"), sourceOf(scripts[0]!));
      assert.equal(policy.get("default-src"), "'none'");
      assert.equal(policy.has("connect-src"), false);
      assert.doesNotMatch(both.html, /\son[a-z]+=/iu);

      const plain = await open(`/${afterPicture.id}`);
      assert.deepEqual(scriptsIn(plain.html), []);
      assert.equal(policyOf(plain).has("script-src"), false);
    });

    it("lays shapes over each other that are at most about a hundredth apart", async () => {
      const wide = await picture("wide.png", { width: 1000, height: 500 });
      for (const [width, height, compares] of [
        [1000, 500, "pair"],
        [500, 250, "pair"],
        [1000, 505, "pair"],
        [1000, 495, "pair"],
        [1000, 507, "beside"],
        [1000, 493, "beside"],
        [1010, 700, "beside"],
        [1000, 4000, "beside"],
        [1013, 700, undefined],
        [500, 1000, undefined],
        [1, 1, undefined],
      ] as const) {
        const other = await picture("other.png", { width, height });
        const page = await open(`/${wide.id}?before=${other.id}`);
        const [, layout] =
          /<div class="(?:fit )?(pair|beside)[ "]/u.exec(page.html) ?? [];
        assert.equal(layout, compares, `${width} by ${height}`);
      }
    });

    it("enlarges two small ones of different shapes, with room for the words", async () => {
      const older = await picture("older.png", { width: 16, height: 16 });
      const newer = await picture("newer.png", { width: 16, height: 20 });
      const page = await open(`/${newer.id}?before=${older.id}`);
      assert.match(
        page.html,
        /<div class="beside enlarged" style="--max:208px;--ratio:0\.8000">/u,
      );
    });

    it("compares photos taken sideways as they are shown", async () => {
      const photo = async (name: string, height: number) =>
        upload(
          await sharp({
            create: { width: 600, height, channels: 3, background: "teal" },
          })
            .withMetadata({ orientation: 6 })
            .jpeg()
            .toBuffer(),
          name,
          "image/jpeg",
        );
      const [older, newer] = [
        await photo("older.jpg", 400),
        await photo("newer.jpg", 400),
      ];
      const page = await open(`/${newer.id}?before=${older.id}`);
      assert.match(page.html, /<div class="fit pair" style="--max:400px;/u);
      assert.match(page.html, /alt="newer\.jpg" width="400" height="600"/u);
    });

    it("goes by the stored copies, as the library does, also for a picture that may move", async () => {
      const webp = async (name: string, width: number, height: number) => {
        const contents = await sharp({
          create: { width, height, channels: 3, background: "teal" },
        })
          .webp()
          .toBuffer();
        const file = await upload(contents, name, "image/webp");
        while (await processNextDerivativeJob(service, "shared-links"));
        assert.ok(await service.getDerivative(file.id, "standard"));
        return file;
      };
      const older = await webp("older.webp", 2200, 1100);
      const newer = await webp("newer.webp", 2000, 1600);
      const page = await open(`/${newer.id}?before=${older.id}`);
      assert.match(page.html, /<div class="beside"/u);
    });

    it("puts pages of different lengths next to each other, without a script", async () => {
      const short = await picture("before-page.png", { height: 900 });
      const long = await picture("after-page.png", { height: 1200 });
      const page = await open(`/${long.id}?before=${short.id}`);
      assert.match(
        page.html,
        new RegExp(
          `<div class="beside scrolls" style="--max:400px;--ratio:0\\.3333"><figure><figcaption>Before</figcaption><a class="before" href="/raw/${short.id}"><img [^>]*alt="Before" width="400" height="900"[^>]*></a></figure><figure><figcaption>After</figcaption><a class="after" href="/raw/${long.id}"><img [^>]*alt="after-page\\.png" width="400" height="1200"[^>]*></a></figure></div>`,
          "u",
        ),
      );
      assert.match(page.html, /title="page">page<\/h1>/u);
      assert.ok(!page.html.includes('class="sides"'));
      assert.deepEqual(scriptsIn(page.html), []);
      assert.equal(policyOf(page).has("script-src"), false);
    });

    it("enlarges two small pictures, so that the handle doesn't hide them", async () => {
      for (const [width, height, shown] of [
        [16, 16, 208],
        [64, 40, 256],
        [199, 80, 398],
        [200, 80, 200],
        [6000, 60, 6000],
        // Long enough to scroll.
        [60, 900, 240],
      ] as const) {
        const newer = await picture("newer.png", { width, height });
        const older = await picture("older.png", { width, height });
        const both = await open(`/${newer.id}?before=${older.id}`);
        const [, kind, max] =
          /<div class="fit (?:scrolls )?pair( enlarged)?" style="--max:(\d+)px;/u.exec(
            both.html,
          )!;
        const what = `${width} by ${height}`;
        assert.equal(Number(max), shown, what);
        assert.equal(Boolean(kind), shown !== width, what);
        // On its own it keeps its size.
        const alone = await open(`/${newer.id}`);
        assert.ok(alone.html.includes(`style="--max:${width}px;`), what);
      }
    });

    it("shows the usual page for every other second file, and never says why", async () => {
      const deleted = await picture("deleted-secret.png");
      await service.delete(deleted.id);
      const lost = await picture("lost-secret.png");
      await rm(service.storagePath(lost));
      const secrets = [
        await picture("private-secret.png", { visibility: "private" }),
        await picture("protected-secret.png", { visibility: "protected" }),
        deleted,
        lost,
        await picture("square-secret.png", { width: 300, height: 300 }),
        await upload("not a picture", "words-secret.txt", "text/plain"),
        await upload("not a picture", "broken-secret.png", "image/png"),
        await upload(
          '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="250"/>',
          "drawing-secret.svg",
          "image/svg+xml",
        ),
        await upload("not a video", "clip-secret.mp4", "video/mp4"),
        await upload("PK", "bundle-secret.zip", "application/zip"),
      ];
      const { id } = afterPicture;
      const good = beforePicture.id;
      const plain = await open(`/${id}`);
      for (const [why, query] of [
        ...secrets.map((file) => [file.name, `before=${file.id}`] as const),
        ["no such file", "before=0000000"],
        ["the same file", `before=${id}`],
        ["named twice", `before=${good}&before=${good}`],
        ["two different ones", `before=${good}&before=${secrets[0]!.id}`],
        ["good after bad", `before=0000000&before=${good}`],
        ["nothing", "before="],
        ["no value", "before"],
        ["too short", `before=${good.slice(1)}`],
        ["too long", `before=${good}0`],
        ["with a space", `before=%20${good}`],
        ["with a line break", `before=${good}%0A`],
        ["with a zero byte", `before=${good}%00`],
        ["a path", `before=../${good}`],
        ["an address", `before=${encodeURIComponent(`${ORIGIN}/${good}`)}`],
        ["markup", "before=%22%3E%3Cscript%3Ealert(1)%3C%2Fscript%3E"],
        ["broken escapes", "before=%E0%A4%A"],
        ["very long", `before=${"a".repeat(8_000)}`],
        ["an object's own name", "before=__proto__"],
        ["as a list", `before[]=${good}`],
        ["another case", `BEFORE=${good}`],
      ] as const) {
        assert.deepEqual(await open(`/${id}?${query}`), plain, why);
        const head = await HEAD(...requestFor(`/${id}?${query}`, {}, "HEAD"));
        assert.deepEqual([...head.headers.entries()], plain.headers, why);
        assert.equal(await head.text(), "", why);
      }
    });

    it("takes as long to refuse a file that is there as one that isn't", async () => {
      const hidden = await picture("hidden.png", { visibility: "private" });
      for (const id of [hidden.id, "0000000", afterPicture.id, ""]) {
        const startedAt = performance.now();
        await open(`/${afterPicture.id}?before=${id}`);
        const steps =
          (performance.now() - startedAt) / UNAVAILABLE_TIMING_FLOOR_MS;
        assert.ok(steps >= 1, `${id} answered early`);
      }
    });

    it("checks each file for whoever asks", async () => {
      const closed = await picture("closed.png", { visibility: "protected" });
      const own = await picture("own.png", { visibility: "private" });
      const compares = async (
        first: StoredFile,
        second: StoredFile,
        headers: Record<string, string>,
      ) =>
        (await open(`/${first.id}?before=${second.id}`, headers)).html.includes(
          'class="fit pair"',
        );
      const guest = {};
      const key = { authorization: `Bearer ${TOKEN}` };
      for (const [who, headers, seesClosed, seesOwn] of [
        ["a guest", guest, false, false],
        ["another member", { cookie: member }, true, false],
        ["its owner", { cookie: owner }, true, true],
        ["an admin's key", key, true, true],
        ["a cookie nobody gave out", { cookie: `${owner}x` }, false, false],
      ] as const) {
        assert.equal(
          await compares(afterPicture, closed, headers),
          seesClosed,
          `${who}, for signed in`,
        );
        assert.equal(
          await compares(afterPicture, own, headers),
          seesOwn,
          `${who}, private`,
        );
      }
    });

    it("says nothing about either when the first one can't be opened", async () => {
      const own = await picture("own-secret.png", { visibility: "private" });
      const missing = await open("/0000000");
      assert.match(missing.html, /File unavailable/u);
      for (const address of [
        `/${own.id}?before=${beforePicture.id}`,
        `/0000000?before=${beforePicture.id}`,
        `/0000000?before=${own.id}`,
      ])
        assert.deepEqual(await open(address), missing, address);
      assert.deepEqual(
        await open(`/${own.id}?before=${beforePicture.id}`, { cookie: member }),
        missing,
      );
    });

    it("leaves the second one out when it is taken back while the page is made", async () => {
      const taken = await picture("taken-back.png");
      const plain = await open(`/${afterPicture.id}`);
      const get = service.get.bind(service);
      let reads = 0;
      service.get = async (id: string) => {
        if (id === taken.id && (reads += 1) === 2)
          await service.update(id, { visibility: "private" });
        return get(id);
      };
      try {
        assert.deepEqual(
          await open(`/${afterPicture.id}?before=${taken.id}`),
          plain,
        );
        assert.equal(reads, 2);
      } finally {
        service.get = get;
      }
    });
  });

  describe("and the library", () => {
    const LINK = /Open in library/u;

    it("leads there only for someone who is signed in", async () => {
      for (const visibility of ["public", "protected", "private"] as const) {
        const file = await picture("mine.png", { visibility });
        const page = await open(`/${file.id}`, { cookie: owner });
        assert.match(
          page.html,
          new RegExp(
            `<a class="button plain library" href="/files\\?sel=${file.id}"><span>Open in library</span>`,
            "u",
          ),
        );
        assert.deepEqual(scriptsIn(page.html), []);
        assert.equal(new Map(page.headers).get("cache-control"), "no-store");
      }
      for (const headers of [
        {},
        { cookie: `${owner}x` },
        { cookie: "__Host-fs_session=" },
        { cookie: owner.replace("__Host-", "") },
        { authorization: `Bearer ${TOKEN}` },
        { authorization: "Bearer wrong", cookie: owner },
      ] as Array<Record<string, string>>) {
        const page = await open(`/${afterPicture.id}`, headers);
        assert.doesNotMatch(page.html, LINK);
        assert.doesNotMatch(page.html, /\/files\?/u);
        assert.deepEqual(scriptsIn(page.html), []);
      }
    });

    it("never mentions other files of the same set", async () => {
      for (const headers of [undefined, { cookie: owner }]) {
        const page = await open(`/${afterPicture.id}`, headers);
        assert.ok(!page.html.includes(beforePicture.id));
        assert.ok(!page.html.includes("before-garden"));
      }
    });

    it("asks again from the page itself when the link was on another site", async () => {
      const elsewhere = { "sec-fetch-site": "cross-site" };
      const pair = `/${afterPicture.id}?before=${beforePicture.id}`;
      const [compare] = scriptsIn((await open(pair)).html);
      // Without the cookie it can't know, so it tells nobody what it asks for.
      const arrived = await open(`/${afterPicture.id}`, elsewhere);
      assert.doesNotMatch(arrived.html, LINK);
      assert.doesNotMatch(arrived.html, /\/files\?/u);
      const [again, ...rest] = scriptsIn(arrived.html);
      assert.deepEqual(rest, []);
      const allowed = `${sourceOf(compare!)} ${sourceOf(again!)}`;
      assert.equal(policyOf(arrived).get("script-src"), allowed);
      assert.equal(policyOf(arrived).get("connect-src"), "'self'");

      const both = await open(pair, elsewhere);
      assert.deepEqual(scriptsIn(both.html), [compare, again]);
      assert.equal(policyOf(both).get("script-src"), allowed);

      // WebKit calls a reload of such a page the page's own, and leaves the
      // cookie out all the same.
      assert.deepEqual(
        await open(`/${afterPicture.id}`, { "sec-fetch-site": "same-origin" }),
        arrived,
      );
      // It also leaves it out on the way back, which it says nobody asked for.
      assert.deepEqual(
        await open(`/${afterPicture.id}`, { "sec-fetch-site": "none" }),
        arrived,
      );
      for (const headers of [
        { "sec-fetch-site": "none", "sec-fetch-user": "?1" },
        { "sec-fetch-site": "same-site" },
        {},
      ])
        assert.deepEqual(
          scriptsIn(
            (
              await open(
                `/${afterPicture.id}`,
                headers as Record<string, string>,
              )
            ).html,
          ),
          [],
        );
    });

    it("has no reason to ask again once the browser sent its cookie", async () => {
      const plain = await open(`/${afterPicture.id}`);
      for (const site of ["cross-site", "same-origin"]) {
        const from = { "sec-fetch-site": site };
        const known = await open(`/${afterPicture.id}`, {
          ...from,
          cookie: owner,
        });
        assert.match(known.html, LINK);
        assert.deepEqual(scriptsIn(known.html), []);
        assert.deepEqual(
          await open(`/${afterPicture.id}`, { ...from, cookie: `${owner}x` }),
          plain,
        );
      }
    });

    it("gives no second picture away while it can't know who it is for", async () => {
      const own = await picture("own-secret.png", { visibility: "private" });
      const link = `/${afterPicture.id}?before=${own.id}`;
      for (const site of ["cross-site", "same-origin"]) {
        const from = { "sec-fetch-site": site };
        const plain = await open(`/${afterPicture.id}`, from);
        assert.deepEqual(await open(link, from), plain, site);
        // What the page gets when it asks again, for them and for others.
        const answer = await open(link, { ...from, cookie: owner });
        assert.match(answer.html, /class="fit pair"/u);
        assert.match(answer.html, LINK);
        assert.doesNotMatch(
          (await open(link, { ...from, cookie: member })).html,
          /class="fit pair"|own-secret/u,
        );
      }
    });

    it("asks again for a file it can't show, once and whatever the reason", async () => {
      const own = await picture("own-secret.png", { visibility: "private" });
      const elsewhere = { "sec-fetch-site": "cross-site" };
      const again = /<meta http-equiv="refresh" content="0">/u;
      const arrived = await open(`/${own.id}`, elsewhere);
      assert.match(arrived.html, again);
      assert.ok(!arrived.html.includes("own-secret"));
      for (const address of ["/0000000", "/not-an-id", `/${own.id}?before=x`]) {
        assert.deepEqual(await open(address, elsewhere), arrived, address);
        const head = await HEAD(...requestFor(address, elsewhere, "HEAD"));
        assert.deepEqual([...head.headers.entries()], arrived.headers);
      }
      assert.deepEqual(
        await open(`/${own.id}`, { "sec-fetch-site": "none" }),
        arrived,
      );
      // The page asks by itself then, with the cookie if there is one.
      const asked = { "sec-fetch-site": "same-origin" };
      assert.match(
        (await open(`/${own.id}`, { ...asked, cookie: owner })).html,
        LINK,
      );
      const usual = await open("/0000000");
      assert.doesNotMatch(usual.html, again);
      for (const headers of [
        asked,
        { "sec-fetch-site": "none", cookie: member },
        { "sec-fetch-site": "none", "sec-fetch-user": "?1" },
        { ...elsewhere, cookie: member },
        { ...elsewhere, cookie: `${owner}x` },
      ] as Array<Record<string, string>>)
        assert.deepEqual(
          await open(`/${own.id}`, headers),
          usual,
          JSON.stringify(headers),
        );
    });

    it("doesn't keep a session alive for a look at a public file", async () => {
      const resolve = service.auth.resolveSession.bind(service.auth);
      const slides: Array<boolean | undefined> = [];
      service.auth.resolveSession = async (token, now, options) => {
        slides.push(options?.slide);
        return resolve(token, now, options);
      };
      try {
        await open(`/${afterPicture.id}`, { cookie: owner });
      } finally {
        service.auth.resolveSession = resolve;
      }
      assert.deepEqual(slides, [false]);
    });
  });
});
