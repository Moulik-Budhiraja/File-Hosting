import { useEffect, useRef } from "react";

const KEY = "fs.scroll";
const MOVES = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/** How far down this list was when the page was last left, if it was. */
function lastPlace(list: string): number {
  const [entry] = performance.getEntriesByType?.("navigation") ?? [];
  const { type } = (entry ?? {}) as Partial<PerformanceNavigationTiming>;
  if (type !== "reload" && type !== "back_forward") return 0;
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as {
      list: string;
      top: number;
    } | null;
    return kept?.list === list ? kept.top : 0;
  } catch {
    return 0;
  }
}

/**
 * After a reload the browser goes back to where the page was, but no further
 * than the files sent with it reach. This goes the rest of the way once all of
 * them are here, unless the reader has moved on by then.
 */
export function useReturnToScroll(
  active: boolean,
  list: string,
  complete: boolean,
): void {
  const now = useRef({ active, list });
  now.current = { active, list };
  const wanted = useRef(0);
  useEffect(() => {
    const { active, list } = now.current;
    wanted.current = active ? lastPlace(list) : 0;
    const forget = () => void (wanted.current = 0);
    for (const move of MOVES)
      window.addEventListener(move, forget, { once: true, passive: true });
    const keep = () => {
      try {
        const { active, list } = now.current;
        if (active)
          sessionStorage.setItem(
            KEY,
            JSON.stringify({ list, top: window.scrollY }),
          );
        else sessionStorage.removeItem(KEY);
      } catch {
        // Private windows can refuse. The reload then lands where it can.
      }
    };
    window.addEventListener("pagehide", keep);
    return () => {
      for (const move of MOVES) window.removeEventListener(move, forget);
      window.removeEventListener("pagehide", keep);
    };
  }, []);
  useEffect(() => {
    if (!complete || wanted.current === 0) return;
    const top = wanted.current;
    wanted.current = 0;
    if (Math.abs(window.scrollY - top) > 1) window.scrollTo(0, top);
  }, [complete]);
}
