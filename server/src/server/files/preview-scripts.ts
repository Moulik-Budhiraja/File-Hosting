import { createHash } from "node:crypto";

// The public page runs nothing a file brings along. These two are ours, and
// the page's policy names each by its digest, so nothing else can run.

/** Moves the line between two pictures. Without it only the newer one shows. */
export const COMPARE_SCRIPT = `{
  const frame = document.querySelector(".pair");
  const [after, before, wipe] = frame.children;
  const handle = wipe.querySelector("[role=slider]");
  const sides = document.querySelector(".sides");
  let at = 50;
  let drag = null;

  const put = (share) => {
    at = Math.min(100, Math.max(0, share));
    const shown = Math.round(at);
    frame.style.setProperty("--at", at + "%");
    handle.setAttribute("aria-valuenow", shown);
    handle.setAttribute("aria-valuetext", shown + "%");
  };
  const show = (side) => {
    for (const each of sides.children)
      each.setAttribute("aria-pressed", String(each.value === side));
    wipe.hidden = side !== "compare";
    after.inert = side === "before";
    before.inert = side === "after";
    if (side === "compare") put(at);
    else frame.style.setProperty("--at", side === "before" ? "100%" : "0%");
  };
  const follow = (event) => {
    const box = frame.getBoundingClientRect();
    put(((event.clientX - drag.grip - box.left) / box.width) * 100);
  };

  sides.addEventListener("click", (event) => {
    const side = event.target.closest("button");
    if (side) show(side.value);
  });
  wipe.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    // Held off its middle, the handle stays under the same part of a finger.
    const { left, width } = handle.getBoundingClientRect();
    const held = handle.contains(event.target);
    drag = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      held,
      grip: held ? event.clientX - left - width / 2 : 0,
      moved: false,
      at,
    };
    wipe.setPointerCapture(event.pointerId);
  });
  wipe.addEventListener("pointermove", (event) => {
    if (event.pointerId !== drag?.id) return;
    if (!drag.moved) {
      const across = Math.abs(event.clientX - drag.x);
      const along = Math.abs(event.clientY - drag.y);
      // A finger that scrolls the page moves to the side as well.
      const scrolls =
        !drag.held && event.pointerType !== "mouse" && along >= across;
      if (across <= 3 || scrolls) return;
    }
    drag.moved = true;
    frame.dataset.dragging = "";
    follow(event);
  });
  wipe.addEventListener("pointerup", (event) => {
    if (event.pointerId !== drag?.id) return;
    delete frame.dataset.dragging;
    if (!drag.moved && !drag.held) follow(event);
    drag = null;
    // The arrow keys go on from here. Fingers have none, and nobody who points
    // needs a ring around what they point at.
    if (event.pointerType !== "touch")
      handle.focus({ preventScroll: true, focusVisible: false });
  });
  wipe.addEventListener("pointercancel", (event) => {
    if (event.pointerId !== drag?.id) return;
    // It was the page that moved after all.
    delete frame.dataset.dragging;
    put(drag.at);
    drag = null;
  });
  handle.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const to = { ArrowLeft: at - 4, ArrowRight: at + 4, Home: 0, End: 100 }[
      event.key
    ];
    if (to === undefined) return;
    event.preventDefault();
    put(to);
  });

  before.hidden = false;
  sides.hidden = false;
  show("compare");
}`;

/**
 * Browsers leave the session cookie out when a link on another site opens the
 * page, so the server can't tell who it is for. The page asks once more by
 * itself, which does send the cookie. From the answer it takes over the link
 * to the library, and the picture from before if only this person may see it,
 * with what the page says about the two.
 */
export const ASK_AGAIN_SCRIPT = `(async () => {
  const answer = await fetch(location.href, { priority: "low" });
  const html = await answer.text();
  const page = new DOMParser().parseFromString(html, "text/html");
  const link = page.querySelector(".library");
  if (link) document.querySelector(".actions").prepend(link);

  const both = ".pair, .beside";
  const pair = page.querySelector(both);
  if (!pair || document.querySelector(both)) return;
  const alone = document.querySelector(".fit");
  const after = pair.querySelector(".after");
  const before = pair.querySelector(".before");
  const newer = alone.firstElementChild;
  const older = document.importNode(before.firstElementChild);
  // Nothing changes until both are here, so that neither blinks.
  await older.decode().catch(() => {});
  after.replaceChildren();
  before.replaceChildren();
  alone.replaceWith(pair);
  after.append(newer);
  before.append(older);
  for (const part of [".file", ".details"])
    document.querySelector(part).replaceWith(page.querySelector(part));
  const sides = page.querySelector(".sides");
  if (!sides) return;
  document.querySelector(".start").after(sides);
  // Scripts of a parsed page never run. A new one with the same text does.
  const compare = document.createElement("script");
  compare.text = page.querySelector("script").text;
  document.body.append(compare);
})().catch(() => {});`;

/** What a page's policy has to say for exactly these scripts to run. */
export function scriptSources(scripts: readonly string[]): string {
  return scripts
    .map(
      (script) =>
        `'sha256-${createHash("sha256").update(script).digest("base64")}'`,
    )
    .join(" ");
}
