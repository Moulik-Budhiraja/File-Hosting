// The page arrives drawn, so its buttons can be pressed before the script that
// makes them work is there. The last such click is kept, and made again then.

declare global {
  interface Window {
    earlyClick?: MouseEvent;
  }
}

/** Runs in the page before anything else does. */
export const KEEP_EARLY_CLICK =
  'addEventListener("click",function(e){window.earlyClick=e},true)';

/** For a click that did reach the page's own handlers. */
export function clickWasHeard(event: MouseEvent): void {
  if (window.earlyClick === event) window.earlyClick = undefined;
}

let done = false;

/** For the part of the page that starts last, with everything around it. */
export function makeEarlyClick(): void {
  if (done) return;
  done = true;
  const target = window.earlyClick?.target;
  window.earlyClick = undefined;
  // Links have worked all along.
  if (target instanceof Element && target.isConnected)
    target.closest("button")?.click();
}
