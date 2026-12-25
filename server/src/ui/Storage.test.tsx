import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ResponseCache, ResponseCacheContext } from "@/lib/response-cache";
import { Storage, type SystemSnapshot } from "./Storage";

const GB = 1024 ** 3;
const MB = 1024 ** 2;

const upload: SystemSnapshot["transfers"][number] = {
  direction: "upload",
  name: "cluster.tar.zst",
  bytes: 12.7 * MB,
  total_bytes: 18.7 * MB,
  started_at: "2026-07-31T09:40:00.000Z",
};

const idle: SystemSnapshot = {
  version: "1.8.2",
  node: "v22.18.0",
  uptime_seconds: 98_640,
  storage: {
    volume_total_bytes: 460 * GB,
    volume_used_bytes: 200 * GB,
    free_bytes: 260 * GB,
    object_bytes: 131 * MB,
    object_count: 200,
    public_count: 100,
    protected_count: 72,
    private_count: 28,
    temp_part_count: 0,
  },
  database: { db_bytes: 2.1 * MB },
  transfers: [],
  config: {
    max_upload_bytes: 10 * GB,
    min_free_bytes: GB,
    public_url: "https://files.example.test",
  },
};

const tags = {
  count: 200,
  bytes: 131 * MB,
  untagged: { count: 2, bytes: 5.5 * MB, last_uploaded_at: "2026-07-31" },
  tags: ["bcu", "a", "b", "c", "d", "e"].map((name, index) => ({
    name,
    count: 1,
    bytes: (name === "bcu" ? 80 : 6 - index) * MB,
    last_uploaded_at: "2026-07-31",
  })),
};

let system: () => Promise<Response> | Response;
let tagSizes: () => Promise<Response> | Response;
let systemCalls = 0;
let tagCalls = 0;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  fireEvent(document, new Event("visibilitychange"));
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  systemCalls = 0;
  tagCalls = 0;
  system = () => json(idle);
  tagSizes = () => json(tags);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      if (input === "/api/system") {
        systemCalls += 1;
        return system();
      }
      if (input === "/api/tags") {
        tagCalls += 1;
        return tagSizes();
      }
      throw new Error(`unexpected ${input}`);
    }),
  );
});

afterEach(() => {
  cleanup();
  setVisibility("visible");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("shows free space, sizes by tag and the server's real values", async () => {
  render(<Storage />);
  expect(screen.getByText("Loading…")).toBeTruthy();
  await pass(0);
  expect(screen.getByText("260 GB")).toBeTruthy();
  expect(screen.getByRole("img", { name: "43% used" })).toBeTruthy();

  const byTag = screen.getByRole("region", { name: "131 MB of files, by tag" });
  const rows = () => within(byTag).getAllByRole("listitem");
  // Largest first, files without a tag among them, the rest on request.
  expect(rows().map((row) => row.textContent)).toEqual([
    "bcu80.0 MB",
    "Untagged5.5 MB",
    "a5.0 MB",
    "b4.0 MB",
    "c3.0 MB",
  ]);
  fireEvent.click(within(byTag).getByRole("button", { name: "Show all" }));
  expect(rows()).toHaveLength(7);

  const server = screen.getByRole("region", { name: "Server" });
  expect(within(server).getByText("10 GB")).toBeTruthy();
  expect(within(server).getByText("1 GB")).toBeTruthy();
  expect(within(server).getByText("2.1 MB")).toBeTruthy();
  expect(within(server).getByText("1.8.2, running for 1 day")).toBeTruthy();
  // Nothing is moving and there is room, so neither is mentioned.
  expect(screen.queryByText("Transferring now")).toBeNull();
  expect(screen.queryByText(/New uploads are refused/)).toBeNull();
});

test("a reserve too small to be one is not mentioned", async () => {
  const shown = async (min_free_bytes: number) => {
    system = () =>
      json({ ...idle, config: { ...idle.config, min_free_bytes } });
    render(<Storage />);
    await pass(0);
    const said = screen.queryByText("Always kept free") !== null;
    cleanup();
    return said;
  };
  expect(await shown(GB)).toBe(true);
  expect(await shown(1024)).toBe(false);
  expect(await shown(0)).toBe(false);
});

test("the server's values wait for the sizes above them, which would push them down", async () => {
  let answer!: (response: Response) => void;
  tagSizes = () =>
    new Promise<Response>((resolve) => {
      answer = resolve;
    });
  render(<Storage />);
  await pass(0);
  expect(screen.getByText("260 GB")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Server" })).toBeNull();
  answer(json(tags));
  await pass(0);
  expect(screen.getByText("131 MB of files, by tag")).toBeTruthy();
  expect(screen.getByRole("region", { name: "Server" })).toBeTruthy();
});

test("the server's values show even when the sizes by tag can't be loaded", async () => {
  tagSizes = () => Promise.reject(new TypeError("offline"));
  render(<Storage />);
  await pass(0);
  expect(screen.getByRole("alert").textContent).toContain(
    "Couldn't load files by tag.",
  );
  expect(screen.getByRole("region", { name: "Server" })).toBeTruthy();
});

test("the bar tells the files here from everything else on the server", async () => {
  const withFiles = (object_bytes: number) => () =>
    json({ ...idle, storage: { ...idle.storage, object_bytes } });
  const parts = () =>
    Array.from(
      screen.getByRole("img", { name: "43% used" }).children,
      (part) => [
        part.getAttribute("data-part"),
        Math.round(parseFloat((part as HTMLElement).style.width)),
      ],
    );
  system = withFiles(46 * GB);
  render(<Storage />);
  await pass(0);
  expect(parts()).toEqual([
    ["files", 10],
    ["other", 33],
  ]);
  // Each colour is named, by the same mark that gives the bar its own.
  for (const [part, name] of [
    ["files", "Files here"],
    ["other", "Everything else on the server"],
  ] as const)
    expect(screen.getByText(name).getAttribute("data-part")).toBe(part);

  // Kept on another disk, they can be more than what is used on this one.
  system = withFiles(300 * GB);
  await pass(5_000);
  expect(parts()).toEqual([
    ["files", 43],
    ["other", 0],
  ]);
});

test("remembered numbers show at once, and are not asked for again", async () => {
  const cache = new ResponseCache(
    { "/api/system": idle, "/api/tags": tags },
    Date.now(),
  );
  render(
    <ResponseCacheContext.Provider value={cache}>
      <Storage />
    </ResponseCacheContext.Provider>,
  );
  expect(screen.getByText("260 GB")).toBeTruthy();
  expect(screen.getByText("131 MB of files, by tag")).toBeTruthy();
  await pass(4_900);
  expect([systemCalls, tagCalls]).toEqual([0, 0]);
  await pass(200);
  expect(systemCalls).toBe(1);
});

test("a transfer remembered from a while ago is not shown as still moving", async () => {
  system = () => new Promise<Response>(() => {});
  const cache = new ResponseCache(
    { "/api/system": { ...idle, transfers: [upload] }, "/api/tags": tags },
    Date.now() - 60_000,
  );
  render(
    <ResponseCacheContext.Provider value={cache}>
      <Storage />
    </ResponseCacheContext.Provider>,
  );
  expect(screen.getByText("260 GB")).toBeTruthy();
  expect(screen.queryByText("Transferring now")).toBeNull();
  await pass(0);
  expect(systemCalls).toBe(1);
});

test("refreshes every five seconds, and every second while something moves", async () => {
  render(<Storage />);
  await pass(0);
  expect(systemCalls).toBe(1);
  await pass(4_900);
  expect(systemCalls).toBe(1);
  system = () => json({ ...idle, transfers: [upload] });
  await pass(200);
  expect(systemCalls).toBe(2);
  const moving = screen.getByRole("region", { name: "Transferring now" });
  expect(within(moving).getByText("cluster.tar.zst")).toBeTruthy();
  expect(within(moving).getByText("12.7 of 18.7 MB")).toBeTruthy();

  await pass(3_050);
  expect(systemCalls).toBe(5);
  system = () => json(idle);
  await pass(1_000);
  expect(systemCalls).toBe(6);
  expect(screen.queryByText("Transferring now")).toBeNull();
  await pass(4_800);
  expect(systemCalls).toBe(6);
});

test("a hidden tab asks for nothing, and catches up when it is back", async () => {
  render(<Storage />);
  await pass(0);
  act(() => setVisibility("hidden"));
  await pass(60_000);
  expect(systemCalls).toBe(1);
  act(() => setVisibility("visible"));
  await pass(0);
  expect(systemCalls).toBe(2);
  await pass(5_000);
  expect(systemCalls).toBe(3);
});

test("a slow answer never leads to a second request at the same time", async () => {
  let answer!: (response: Response) => void;
  system = () =>
    new Promise<Response>((resolve) => {
      answer = resolve;
    });
  render(<Storage />);
  await pass(30_000);
  act(() => setVisibility("hidden"));
  act(() => setVisibility("visible"));
  await pass(0);
  expect(systemCalls).toBe(1);
  answer(json(idle));
  await pass(5_000);
  expect(systemCalls).toBe(2);
});

test("a failed refresh keeps the last numbers, says so, and hides transfers", async () => {
  system = () => json({ ...idle, transfers: [upload] });
  render(<Storage />);
  await pass(0);
  expect(screen.getByText("Transferring now")).toBeTruthy();
  system = () => Promise.reject(new TypeError("offline"));
  await pass(1_000);
  expect(screen.getByRole("status").textContent).toContain(
    "Couldn't refresh, showing the last known numbers.",
  );
  expect(screen.getByText("260 GB")).toBeTruthy();
  expect(screen.queryByText("Transferring now")).toBeNull();

  system = () => json(idle);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await pass(0);
  expect(screen.queryByText(/Couldn't refresh/)).toBeNull();
});

test("a first load that fails can be retried", async () => {
  system = () => Promise.reject(new TypeError("offline"));
  render(<Storage />);
  await pass(0);
  expect(screen.getByText("Couldn't load storage")).toBeTruthy();
  system = () => json(idle);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await pass(0);
  expect(screen.getByText("260 GB")).toBeTruthy();
});

test("sizes by tag are asked for again only when the stored files change", async () => {
  render(<Storage />);
  await pass(0);
  await pass(10_000);
  expect(tagCalls).toBe(1);
  system = () =>
    json({ ...idle, storage: { ...idle.storage, object_count: 201 } });
  await pass(5_000);
  expect(tagCalls).toBe(2);
});

test("little free space is a warning, and being out of it a different one", async () => {
  const withFree = (free_bytes: number) => () =>
    json({ ...idle, storage: { ...idle.storage, free_bytes } });
  system = withFree(1.4 * GB);
  render(<Storage />);
  await pass(0);
  expect(
    screen.getByText(
      "Space is running low. New uploads are refused below 1 GB.",
    ),
  ).toBeTruthy();
  system = withFree(0.5 * GB);
  await pass(5_000);
  expect(
    screen.getByText("Less than 1 GB is free. New uploads are refused."),
  ).toBeTruthy();
});
