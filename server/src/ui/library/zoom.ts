import { prefersStill } from "@/lib/use-look";

const GLIDE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const GROW_MS = 300;
const SHRINK_MS = 260;

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;

/** Where a picture opens from. */
export interface Origin extends Box {
  /** The copy that is on the screen there, which needs no loading. */
  source: string | null;
}

function boxOf(element: Element): Box {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
}

/** What of a tile holds the picture. A small one doesn't fill its tile. */
const holderIn = (tile: Element | null | undefined) =>
  tile?.querySelector<HTMLElement>(
    tile.matches("[data-small]") ? ".picture" : ".tile-picture, .row-picture",
  ) ?? null;

/** The picture of a tile, while enough of it is on the screen to see. */
export function pictureIn(tile: Element | null | undefined): Origin | null {
  const holder = holderIn(tile);
  if (!holder) return null;
  const box = boxOf(holder);
  const image = tile!.querySelector<HTMLImageElement>("img.picture");
  return box.width > 0 &&
    box.top + box.height > 40 &&
    box.top < window.innerHeight - 20
    ? { ...box, source: image?.complete ? image.currentSrc || null : null }
    : null;
}

// A tile that cuts its picture shows the top left of it, so that is the corner
// the two have in common.

/** From one box to another, keeping the picture's own shape. */
function between(from: Box, to: Box): string {
  const scale = Math.max(from.width / to.width, from.height / to.height);
  const x = from.left + (to.width * scale) / 2 - (to.left + to.width / 2);
  const y = from.top + (to.height * scale) / 2 - (to.top + to.height / 2);
  return `translate(${x}px, ${y}px) scale(${scale})`;
}

/** What of the larger picture shows in a tile that cuts it. */
function cut(from: Box, to: Box, radius: number): string {
  const scale = Math.max(from.width / to.width, from.height / to.height);
  const across = Math.max(0, to.width - from.width / scale);
  const down = Math.max(0, to.height - from.height / scale);
  return `inset(0 ${across}px ${down}px 0 round ${radius / scale}px)`;
}

const canAnimate = (element: Element) =>
  "animate" in element && !prefersStill() && !document.hidden;

/** Opens a picture out of its tile. */
export function grow(frame: HTMLElement, from: Box | null): Animation | null {
  if (!from || !canAnimate(frame)) return null;
  const to = boxOf(frame);
  if (!to.width || !to.height) return null;
  return frame.animate(
    [
      { transform: between(from, to), clipPath: cut(from, to, 10) },
      { transform: "none", clipPath: "inset(0 round 10px)" },
    ],
    { duration: GROW_MS, easing: GLIDE },
  );
}

/** A copy of an open picture that stays when the viewer goes. */
export interface Ghost {
  element: HTMLElement;
  box: Box;
}

export function ghostOf(frame: HTMLElement | null): Ghost | null {
  if (!frame || !canAnimate(frame)) return null;
  const box = boxOf(frame);
  if (!box.width || !box.height) return null;
  const element = frame.cloneNode(true) as HTMLElement;
  element.className = "ghost";
  element.setAttribute("aria-hidden", "true");
  element.style.cssText = `left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;${frame.style.cssText}`;
  for (const each of element.querySelectorAll("button, [role=slider], video"))
    each.remove();
  return { element, box };
}

/** Puts an open picture back into its tile, or lets it fade. */
export function shrink(
  { element, box }: Ghost,
  tile: HTMLElement | null,
): void {
  document.body.append(element);
  const to = pictureIn(tile);
  const picture = holderIn(tile);
  if (to && picture) picture.style.visibility = "hidden";
  const animation = to
    ? element.animate(
        [
          { transform: "none", clipPath: "inset(0 round 10px)" },
          { transform: between(to, box), clipPath: cut(to, box, 10) },
        ],
        { duration: SHRINK_MS, easing: GLIDE },
      )
    : element.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120 });
  const end = () => {
    if (picture) picture.style.visibility = "";
    element.remove();
  };
  animation.finished.then(end, end);
}
