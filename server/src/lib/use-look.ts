import { useSyncExternalStore } from "react";

import type { Look } from "@/lib/sets";

const DARK = "(prefers-color-scheme: dark)";
const PHONE = "(max-width: 768px)";

const matches = (media: string): boolean =>
  typeof window !== "undefined" &&
  "matchMedia" in window &&
  window.matchMedia(media).matches;

function watchDark(listener: () => void): () => void {
  const query = "matchMedia" in window ? window.matchMedia(DARK) : null;
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}

/** Whether this browser is in light or dark. The server can't know, so the
 * page itself picks pictures in the stylesheet's way until this does. */
export function useLook(): Look {
  return useSyncExternalStore(
    watchDark,
    () => (matches(DARK) ? "dark" : "light"),
    () => "light",
  );
}

export const prefersStill = (): boolean =>
  matches("(prefers-reduced-motion: reduce)");

/** Where panels come up from the bottom, over what they are about. */
export const isPhone = (): boolean => matches(PHONE);
