import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { PublicUser } from "@/lib/types";
import {
  openConsole,
  prepareBrowser,
  settle,
  shownFiles,
} from "@/testing/console";
import {
  ada,
  FakeServer,
  json,
  makeFile,
  problem,
  sam,
} from "@/testing/fake-server";
import { splitHref } from "@/lib/location";
import { loadConsole, titleOf, type ConsoleSection } from "./load";

const site = vi.hoisted(() => ({
  answer: null as unknown as (request: Request) => Promise<Response>,
  cookies: {} as Record<string, string>,
  agent: "",
}));

// The route handlers have their own tests. Here they only need to be asked.
const route = vi.hoisted(() => () => ({
  GET: (request: Request) => site.answer(request),
}));
vi.mock("@/app/api/auth/me/route", route);
vi.mock("@/app/api/files/route", route);
vi.mock("@/app/api/files/[id]/route", route);
vi.mock("@/app/api/api-keys/route", route);
vi.mock("@/app/api/library/route", route);
vi.mock("@/app/api/system/route", route);
vi.mock("@/app/api/tags/route", route);
vi.mock("@/app/api/users/route", route);
vi.mock("@/server/files/singleton", () => ({
  getFileService: async () => ({ config: { publicUrl: "https://files.test" } }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name in site.cookies ? { value: site.cookies[name] } : undefined,
  }),
  headers: async () =>
    new Headers({ cookie: "session=abc", "user-agent": site.agent }),
}));

let server: FakeServer;
let seen: Array<{ url: string; cookie: string | null }>;

function start(viewer: PublicUser | null) {
  server = new FakeServer(
    [
      makeFile("a.zip", { tags: ["bcu"], owner_id: sam.id }),
      makeFile("b.png", { mime_type: "image/png" }),
    ],
    { viewer },
  );
  server.answer("GET", "/api/api-keys", () =>
    json(200, {
      api_keys: [],
      next_cursor: null,
      counts: { total: 0, active: 0, pending: 0 },
    }),
  );
  seen = [];
  site.cookies = {};
  site.agent = "";
  site.answer = (request) => {
    const url = request.url.replace("https://files.test", "");
    seen.push({ url, cookie: request.headers.get("cookie") });
    return server.fetch(url);
  };
}

const load = (href: string) => {
  const { path, params } = splitHref(href);
  return loadConsole(
    path.slice(1) as ConsoleSection,
    Object.fromEntries(params),
  );
};

beforeEach(() => void prepareBrowser());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("a page comes with everything it needs", () => {
  test.each<[string, "admin" | "member", string[]]>([
    ["/files", "admin", ["a.zip", "b.png"]],
    ["/files", "member", ["a.zip"]],
    ["/files?tag=bcu&visibility=public", "admin", ["a.zip"]],
    ["/files?scope=all&kind=image&q=b", "member", ["b.png"]],
    ["/files?q=*.png", "admin", ["b.png"]],
    ["/files?name=*.png&cursor=old&prev=~", "admin", ["b.png"]],
  ])("%s for an %s", async (href, role, names) => {
    start(role === "admin" ? ada : sam);
    const data = await load(href);
    server.requests.length = 0;
    const rest = server.hold("GET", "/api/library");
    await openConsole(server, href, data);
    expect(shownFiles()).toEqual(names);
    // The other files, for everything that is opened after this.
    expect(server.requests.map((each) => each.url)).toEqual(["/api/library"]);
    rest.release();
    await settle();
    expect(shownFiles()).toEqual(names);
  });

  test("the tab is named after what the address opens", async () => {
    start(ada);
    const [first] = server.files;
    expect(titleOf(await load("/files"))).toBe("Files");
    expect(titleOf(await load("/files?tag=bcu"))).toBe("bcu");
    expect(titleOf(await load(`/files?tag=bcu&sel=${first!.id}`))).toBe(
      first!.name,
    );
    // Without saying anything about one that is not theirs to see.
    expect(titleOf(await load("/files?sel=Nothing"))).toBe("Files");
  });

  test("a link to one file brings that file", async () => {
    start(ada);
    const href = `/files?q=zip&sel=${server.files[1]!.id}`;
    const data = await load(href);
    server.requests.length = 0;
    await openConsole(server, href, data);
    expect(document.querySelector('[role="dialog"]')?.ariaLabel).toBe("b.png");
    // Only the picture's own size is still looked up.
    expect(server.requests.map((each) => each.path).sort()).toEqual([
      `/api/files/${server.files[1]!.id}`,
      "/api/library",
    ]);
  });

  test.each(["/keys", "/keys?scope=mine", "/users", "/tags"])(
    "%s asks for nothing again",
    async (href) => {
      start(ada);
      const data = await load(href);
      server.requests.length = 0;
      await openConsole(server, href, data);
      await settle();
      expect(server.requests.map((each) => each.url)).toEqual([]);
    },
  );
});

test("the answers are asked for as the person who sent the request", async () => {
  start(ada);
  await load("/files");
  expect(seen.length).toBeGreaterThan(1);
  expect(new Set(seen.map((each) => each.cookie))).toEqual(
    new Set(["session=abc"]),
  );
});

test("a member's page never asks for what only admins may see", async () => {
  start(sam);
  for (const href of ["/files", "/users", "/system", "/keys?scope=all"])
    await load(href);
  expect(seen.map((each) => each.url).join()).not.toMatch(
    /users|system|scope=all/u,
  );
});

test("no session is known at once, any other trouble is left to the browser", async () => {
  start(null);
  expect(await load("/files")).toMatchObject({ signedOut: true, me: null });
  expect(seen).toHaveLength(1);

  start(ada);
  server.answer("GET", "/api/auth/me", () => problem(500), 1);
  expect(await load("/files")).toMatchObject({
    signedOut: false,
    me: null,
    responses: {},
  });
  server.answer("GET", "/api/files", () => problem(500), 1);
  const data = await load("/files");
  expect(Object.keys(data.responses)).toEqual(["/api/tags", "/api/users"]);
  site.answer = () => Promise.reject(new Error("no database"));
  expect(await load("/files")).toMatchObject({ signedOut: false, me: null });
});

test("links are made with the address the site is served at", async () => {
  start(ada);
  expect((await load("/files")).origin).toBe("https://files.test");
});

test.each([
  ["1720", "", 1720],
  [undefined, "Mozilla/5.0 (Macintosh)", 1392],
  [undefined, "Mozilla/5.0 (iPhone) Mobile/15E148 Safari", 366],
  // Anything that is no width a page could have is ignored.
  ["1e9", "", 1392],
  ["-5", "", 1392],
  ["<script>", "", 1392],
])(
  "a last width of %s in the cookie and the browser %j mean %i",
  async (cookie, agent, width) => {
    start(ada);
    site.agent = agent;
    if (cookie) site.cookies.fs_width = cookie;
    expect((await load("/files")).width).toBe(width);
  },
);

test("a made-up file id is not looked up", async () => {
  start(ada);
  await load("/files?sel=..%2Fusers");
  expect(seen.some((each) => /files\/|\.\./u.test(each.url))).toBe(false);
});

test.each([
  ["America/New_York", "America/New_York"],
  ["Mars/Base", "UTC"],
  [undefined, "UTC"],
])("a time zone of %s in the cookie means %s", async (cookie, zone) => {
  start(ada);
  if (cookie) site.cookies.fs_tz = cookie;
  site.cookies.fs_view = "list";
  expect(await load("/files")).toMatchObject({
    timeZone: zone,
    layout: "list",
  });
});
