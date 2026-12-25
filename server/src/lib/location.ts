"use client";

import { createContext, useContext, useSyncExternalStore } from "react";

// The signed-in area is one page that changes its URL itself, so moving
// between sections never waits for the server. Next is kept out of it: its
// router writes every address a second time, a moment later, which could put
// back one that was already left.

const listeners = new Set<() => void>();

interface EntryState {
  /** It opened over the entry before it. */
  above?: boolean;
  /** Whose search, tag or open file it holds. */
  owner?: string | null;
}

// Safari allows 100 history changes in 10 seconds and then throws. A long
// search or a held arrow key would get there, so after a burst the page still
// follows at once, and the address bar in steps.
const BURST = 20;
const STEP_MS = 200;

let budget = BURST;
let countedAt = 0;
let unwritten: { href: string; above: boolean } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let steppedBack = false;
let restoring: ReturnType<typeof setTimeout> | undefined;
let listening = false;
let owner: string | null = null;

function emit(): void {
  for (const listener of listeners) listener();
}

/** Next replaces these methods on window.history with its own. */
function change(
  method: "pushState" | "replaceState",
  href: string,
  above: boolean,
): void {
  const state: EntryState = { above, owner };
  History.prototype[method].call(window.history, state, "", href);
}

function isSomeoneElses(): boolean {
  const state = window.history.state as EntryState | null;
  return !!state?.owner && state.owner !== owner;
}

/**
 * Says who the page is showing from now on. Another tab can sign someone else
 * in, and Back must not bring up what the last person searched for. Returns
 * whether the entry on screen was somebody else's.
 */
export function claimHistory(identity: string): boolean {
  owner = identity;
  const wasOther = isSomeoneElses();
  write();
  change(
    "replaceState",
    currentHref() + window.location.hash,
    !wasOther && isAbove(),
  );
  return wasOther;
}

// The page under an open file stays where it is, and may move to another file
// meanwhile. Coming back to it must not put it where it was before.
const RESTORED_MS = 400;

function restoreScroll(mode: ScrollRestoration): void {
  clearTimeout(restoring);
  window.history.scrollRestoration = mode;
}

function onPopState(event: PopStateEvent): void {
  event.stopImmediatePropagation();
  unwritten = null;
  clearTimeout(timer);
  steppedBack = true;
  // From here on, leaving this entry is an ordinary step again. The browser
  // reads this only once the step it is making now is over.
  clearTimeout(restoring);
  restoring = setTimeout(() => restoreScroll("auto"), RESTORED_MS);
  if (isSomeoneElses()) change("replaceState", window.location.pathname, false);
  emit();
}

function subscribe(listener: () => void): () => void {
  if (!listening) {
    // Added once and never removed. Chromium calls window's listeners in the
    // order they were added, and Next's, coming first, would load the page anew.
    listening = true;
    window.addEventListener("popstate", onPopState, true);
    window.addEventListener("pagehide", write);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    write();
    budget = BURST;
  };
}

/** Where the page is, which the address bar may be a moment behind. */
export function currentHref(): string {
  return (
    unwritten?.href ?? `${window.location.pathname}${window.location.search}`
  );
}

function isAbove(): boolean {
  return (
    unwritten?.above ??
    (window.history.state as EntryState | null)?.above === true
  );
}

/** Counts one change, and tells how long it should wait. */
function spend(): number {
  const now = performance.now();
  budget = Math.min(BURST, budget + Math.max(0, now - countedAt) / STEP_MS) - 1;
  countedAt = now;
  return budget >= 0 ? 0 : -budget * STEP_MS;
}

function write(): void {
  clearTimeout(timer);
  if (!unwritten) return;
  const { href, above } = unwritten;
  try {
    change("replaceState", href, above);
    unwritten = null;
  } catch {
    timer = setTimeout(write, 1_000);
  }
}

export function navigate(
  href: string,
  {
    replace = false,
    above = false,
    overPage = false,
  }: {
    replace?: boolean;
    /** Leaving it goes back to the entry before, see goUp. */
    above?: boolean;
    /** The page before it stays on screen underneath. */
    overPage?: boolean;
  } = {},
): void {
  if (href === currentHref()) return;
  steppedBack = false;
  if (replace) {
    const waits = unwritten !== null;
    unwritten = { href, above: above && isAbove() };
    // One that is already waiting takes the newest address along.
    if (!waits) {
      const wait = spend();
      if (wait === 0) write();
      else timer = setTimeout(write, wait);
    }
  } else {
    write();
    spend();
    restoreScroll(overPage ? "manual" : "auto");
    try {
      change("pushState", href, above);
    } catch {
      unwritten = { href, above: false };
      timer = setTimeout(write, 1_000);
    }
  }
  emit();
}

/**
 * Leaves something opened over the page. Going back, when that is where it was
 * opened from, keeps Back from opening it again.
 */
export function goUp(href: string): void {
  if (!isAbove()) return navigate(href);
  write();
  window.history.back();
}

/** Whether this entry was opened over the one before it. */
export const isOpenedAbove = isAbove;

/** True when Back or Forward led here, so the browser restores the scroll. */
export function cameByHistory(): boolean {
  return steppedBack;
}

/**
 * Loads another page from the server. Used around signing in and out, so
 * nothing the last person saw stays in memory for Back to show.
 */
export const page = {
  leaveTo(href: string): void {
    write();
    window.location.replace(href);
  },
};

/** The URL the server rendered, used until the browser takes over. */
export const InitialHrefContext = createContext("/files");

export function useHref(): string {
  const initial = useContext(InitialHrefContext);
  return useSyncExternalStore(subscribe, currentHref, () => initial);
}

export function splitHref(href: string): {
  path: string;
  params: URLSearchParams;
} {
  const at = href.indexOf("?");
  return at === -1
    ? { path: href, params: new URLSearchParams() }
    : {
        path: href.slice(0, at),
        params: new URLSearchParams(href.slice(at + 1)),
      };
}
