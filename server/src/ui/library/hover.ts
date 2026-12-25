import { useEffect, useRef } from "react";

import { sizesFor } from "@/lib/file-view";
import { prefersStill } from "@/lib/use-look";

/** What a tile does while the pointer is on it. */
export type Motion =
  | { kind: "wipe"; source: string; sizes?: string; even: boolean }
  | { kind: "video"; source: string }
  | { kind: "animation"; source: string };

// Passing over a tile on the way elsewhere should start nothing.
const WAIT_MS = 110;
const FADE_MS = 160;

function wipe(live: HTMLElement, motion: Motion & { kind: "wipe" }): void {
  const layer = document.createElement("span");
  layer.className = "tile-wipe";
  // A page that was shorter ends where it ended.
  if (!motion.even) layer.dataset.shared = "";
  const image = new Image();
  image.alt = "";
  image.draggable = false;
  if (motion.sizes) {
    image.sizes = sizesFor(live.clientWidth);
    image.srcset = motion.sizes;
  }
  image.src = motion.source;
  layer.append(image);
  const line = document.createElement("span");
  line.className = "tile-line";
  live.append(layer, line);
  image.decode().then(
    () => live.setAttribute("data-on", ""),
    () => undefined,
  );
}

function play(live: HTMLElement, { source }: Motion): void {
  const video = document.createElement("video");
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.src = source;
  const bar = document.createElement("span");
  bar.className = "tile-progress";
  video.addEventListener("timeupdate", () => {
    const share = video.duration ? video.currentTime / video.duration : 0;
    // Starting over should not run the bar backwards.
    bar.style.transitionDuration = share < 0.05 ? "0s" : "";
    bar.style.transform = `scaleX(${share})`;
  });
  video.addEventListener("playing", () => live.setAttribute("data-on", ""), {
    once: true,
  });
  live.append(video, bar);
  void video.play()?.catch(() => undefined);
}

function animate(live: HTMLElement, { source }: Motion): void {
  const image = new Image();
  image.alt = "";
  image.draggable = false;
  image.addEventListener("load", () => live.setAttribute("data-on", ""));
  image.src = source;
  live.append(image);
}

function start(live: HTMLElement, motion: Motion): void {
  live.replaceChildren();
  if (motion.kind === "wipe") wipe(live, motion);
  else if (prefersStill()) return;
  else if (motion.kind === "video") play(live, motion);
  else animate(live, motion);
}

function stop(live: HTMLElement): void {
  live.removeAttribute("data-on");
  const old = [...live.children];
  for (const video of live.querySelectorAll("video")) video.pause();
  setTimeout(() => {
    for (const each of old) {
      // Ends its download too, which taking it off the page alone does not.
      if (each instanceof HTMLVideoElement) {
        each.removeAttribute("src");
        each.load();
      }
      each.remove();
    }
  }, FADE_MS);
}

/**
 * Brings the tile under the pointer to life: the picture from before the
 * change follows the pointer, a recording plays. It is added to the page
 * directly, so moving over hundreds of tiles draws none of them again.
 */
export function useTileMotion(
  root: React.RefObject<HTMLElement | null>,
  active: boolean,
  motionOf: (setKey: string) => Motion | null,
  /** Hears which tile is likely to be opened next. */
  onLikely: (setKey: string) => void,
): void {
  // A refreshed list has new ones of these, and must not start a recording
  // over that is playing.
  const latest = useRef({ motionOf, onLikely });
  latest.current = { motionOf, onLikely };
  useEffect(() => {
    const list = root.current;
    if (!list || !active) return;
    let tile: HTMLElement | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running: HTMLElement | null = null;

    const follow = (event: PointerEvent) => {
      if (!tile) return;
      const box = tile.getBoundingClientRect();
      const share = Math.min(
        1,
        Math.max(0, (event.clientX - box.left) / box.width),
      );
      tile.style.setProperty("--at", `${(share * 100).toFixed(2)}%`);
    };
    const leave = () => {
      clearTimeout(timer);
      if (running) stop(running);
      running = null;
      tile = null;
    };
    const over = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const next = (event.target as Element).closest<HTMLElement>(
        ".tile[data-set]",
      );
      if (next === tile) return;
      leave();
      const live = next?.querySelector<HTMLElement>(".tile-live");
      if (!next || !live || next.querySelector(".tile-more")) return;
      tile = next;
      follow(event);
      timer = setTimeout(() => {
        latest.current.onLikely(next.dataset.set!);
        const motion = latest.current.motionOf(next.dataset.set!);
        if (!motion) return;
        running = live;
        start(live, motion);
      }, WAIT_MS);
    };
    // A finger gives no warning, but it takes a moment to lift off.
    const down = (event: PointerEvent) => {
      const { set } =
        (event.target as Element).closest<HTMLElement>(".tile[data-set]")
          ?.dataset ?? {};
      if (set) latest.current.onLikely(set);
    };
    list.addEventListener("pointerdown", down);
    list.addEventListener("pointerover", over);
    list.addEventListener("pointermove", follow);
    list.addEventListener("pointerleave", leave);
    return () => {
      leave();
      list.removeEventListener("pointerdown", down);
      list.removeEventListener("pointerover", over);
      list.removeEventListener("pointermove", follow);
      list.removeEventListener("pointerleave", leave);
    };
  }, [root, active]);
}
