import { act, fireEvent, render, screen } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";

import type { ConsoleData } from "@/lib/console-data";
import {
  filesApiPath,
  parseLibraryQuery,
  tagsApiPath,
} from "@/lib/library-query";
import { page, splitHref } from "@/lib/location";
import { Console } from "@/ui/Console";

import type { FakeServer } from "./fake-server";
import { FakeUpload } from "./fake-uploads";

class FakeIntersection {
  static watching = new Set<FakeIntersection>();
  static inView = false;

  constructor(
    private readonly notify: (entries: { isIntersecting: boolean }[]) => void,
  ) {}

  tell(): void {
    this.notify([{ isIntersecting: FakeIntersection.inView }]);
  }

  // Like the real one, it reports once as soon as it starts watching.
  observe(): void {
    FakeIntersection.watching.add(this);
    queueMicrotask(() => {
      if (FakeIntersection.watching.has(this)) this.tell();
    });
  }

  disconnect(): void {
    FakeIntersection.watching.delete(this);
  }
}

/** Scrolls the end of the list into view, or out of it again. */
export async function endInView(inView: boolean): Promise<void> {
  await act(async () => {
    FakeIntersection.inView = inView;
    for (const each of [...FakeIntersection.watching]) each.tell();
  });
  await settle();
}

/** What jsdom has no version of. Call before each test that draws the app. */
export function prepareBrowser(): {
  copied: string[];
  downloads: Array<{ href: string; name: string }>;
  /** Links the page left to the browser, such as one opened in a new tab. */
  followed: string[];
} {
  // Noon, so that files made moments ago are never from yesterday.
  vi.useFakeTimers({
    now: new Date(2026, 11, 24, 12).getTime(),
    toFake: ["Date"],
  });
  onTestFinished(() => void vi.useRealTimers());
  const copied: string[] = [];
  const downloads: Array<{ href: string; name: string }> = [];
  const followed: string[] = [];
  const follow = (event: MouseEvent) => {
    const link = (event.target as Element).closest("a");
    if (!link || event.defaultPrevented) return;
    event.preventDefault();
    if (link.download)
      downloads.push({
        href: link.getAttribute("href")!,
        name: link.download,
      });
    else followed.push(link.getAttribute("href")!);
  };
  window.addEventListener("click", follow);
  onTestFinished(() => window.removeEventListener("click", follow));
  // They say when they are done in newer browsers. An effect that returned that
  // would take the whole page down.
  const scrolled = (): void => Promise.resolve() as unknown as void;
  window.scrollTo = window.scrollBy = scrolled;
  Element.prototype.scrollTo = scrolled;
  Element.prototype.scrollIntoView = scrolled;
  HTMLMediaElement.prototype.play = async () => undefined;
  window.matchMedia = (media) =>
    Object.assign(new EventTarget(), {
      media,
      matches: false,
    }) as MediaQueryList;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  FakeIntersection.watching.clear();
  FakeIntersection.inView = false;
  vi.stubGlobal("IntersectionObserver", FakeIntersection);
  FakeUpload.all = [];
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  return { copied, downloads, followed };
}

/** Answers what a page at this address needs, as the server does. */
export async function pageData(
  server: FakeServer,
  href: string,
  extra: Partial<ConsoleData> = {},
): Promise<ConsoleData> {
  const { path, params } = splitHref(href);
  const responses: Record<string, unknown> = {};
  if (server.viewer && path === "/files") {
    const query = parseLibraryQuery(params, server.viewer.role);
    const selected = params.get("sel");
    const urls = [filesApiPath(query), tagsApiPath(query.mine)];
    if (server.viewer.role === "admin") urls.push("/api/users");
    if (selected) urls.push(`/api/files/${selected}`);
    for (const url of urls) {
      const answer = await server.respond(url);
      if (answer) responses[url] = answer;
    }
  }
  return {
    href,
    me: server.viewer ? server.me() : null,
    signedOut: !server.viewer,
    responses,
    now: Date.now(),
    timeZone: "UTC",
    layout: "grid",
    width: 1392,
    origin: "https://files.test",
    ...extra,
  };
}

/** Opens the console at an address, the way a full page load does. */
export async function openConsole(
  server: FakeServer,
  href = "/files",
  extra: Partial<ConsoleData> = {},
) {
  window.history.replaceState(null, "", href);
  vi.stubGlobal("fetch", server.fetch);
  // The test browser cannot load another page.
  const leaveTo = vi.spyOn(page, "leaveTo").mockReturnValue();
  const data = await pageData(server, href, extra);
  const view = render(<Console data={data} />);
  await settle();
  return { ...view, leaveTo };
}

// Kept from before a test puts the clock under its own control.
const realTimeout = globalThis.setTimeout;

/** Lets every answer that is on its way arrive. */
export async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 3; turn += 1)
      await new Promise((resolve) => realTimeout(resolve, 0));
  });
}

/** Moves a clock the test controls forward. */
export async function pass(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
  await settle();
}

/** Waits for the pause after typing, then for the answer. */
export async function settleTyping(): Promise<void> {
  await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
  await settle();
}

/** Names of the files on screen, in order. A dialog hides what is behind it. */
export function shownFiles({ behind = false } = {}): string[] {
  return screen
    .queryAllByRole("checkbox", { name: /^Select /, hidden: behind })
    .map((box) => box.getAttribute("aria-label")!.slice("Select ".length));
}

/** Names of the files with a check mark. */
/** What the passing message at the bottom says. */
export function toast(): string {
  return document.querySelector(".toast")?.textContent ?? "";
}

export function pickedFiles(): string[] {
  return screen
    .queryAllByRole("checkbox", { name: /^Select /, checked: true })
    .map((box) => box.getAttribute("aria-label")!.slice("Select ".length));
}

/** The link that opens a file. */
export function fileLink(name: string): HTMLElement {
  const box = screen.getByRole("checkbox", { name: `Select ${name}` });
  return box.closest("li")!.querySelector("a")!;
}

export function clickFile(name: string, init: MouseEventInit = {}): void {
  fireEvent.click(fileLink(name), init);
}

export async function goBack(): Promise<void> {
  await travel(() => window.history.back());
}

export async function goForward(): Promise<void> {
  await travel(() => window.history.forward());
}

async function travel(move: () => void): Promise<void> {
  await act(async () => {
    const from = window.location.href;
    move();
    await vi.waitFor(() => {
      if (window.location.href === from) throw new Error("still there");
    });
  });
  await settle();
}
