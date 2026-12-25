import { readFile } from "node:fs/promises";
import path from "node:path";
import { setImmediate, setTimeout } from "node:timers/promises";

const FALLBACK_ORIGIN = "https://files.moulik.dev";
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const pageCache = new Map<string, Buffer>();

function unavailablePage(publicUrl?: string): Buffer {
  const configured = publicUrl ?? process.env.FS_PUBLIC_URL ?? FALLBACK_ORIGIN;
  const origin = new URL(configured).origin;
  const imageUrl = `${origin}/og/0000000.png`;
  const cached = pageCache.get(origin);
  if (cached) return cached;
  const page = Buffer.from(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive">
<meta property="og:site_name" content="File-Hosting">
<meta property="og:title" content="File unavailable">
<meta property="og:description" content="Preview unavailable">
<meta property="og:type" content="website">
<meta property="og:url" content="${origin}">
<meta property="og:image" content="${imageUrl}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:type" content="image/png">
<meta property="og:image:alt" content="File unavailable">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="File unavailable">
<meta name="twitter:description" content="Preview unavailable">
<meta name="twitter:image" content="${imageUrl}">
<meta name="twitter:image:alt" content="File unavailable">
<link rel="canonical" href="${origin}">
<title>File unavailable</title><style>
:root{color-scheme:light dark;--ground:#ffffff;--button:#e3e3e6;--button-hover:#d9d9dd;--ink:#1d1d1f;--accent:#0071e3}
@media (prefers-color-scheme:dark){:root{--ground:#262628;--button:#3a3a3d;--button-hover:#454548;--ink:#f5f5f7;--accent:#0a6fd8}}
body{margin:0;display:grid;place-items:center;min-height:100vh;min-height:100dvh;background:var(--ground);color:var(--ink);font:400 15px/20px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
main{padding:24px;text-align:center}
h1{margin:0;font-size:20px;line-height:26px;font-weight:700;letter-spacing:-.01em;text-wrap:balance}
a{display:inline-flex;align-items:center;min-height:38px;margin-top:20px;padding:0 16px;border-radius:10px;background:var(--button);color:var(--ink);font-weight:600;text-decoration:none}
a:hover{background:var(--button-hover)}
a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (max-width:768px),(pointer:coarse){a{min-height:44px}}
@media (forced-colors:active){a{border:1px solid CanvasText}a:focus-visible{outline-color:Highlight}}
</style></head><body><main><h1>This link doesn't exist or you don't have access.</h1><a href="/login?next=referrer">Sign in</a></main></body></html>`);
  pageCache.set(origin, page);
  return page;
}
let imagePromise: Promise<Buffer> | undefined;
export const UNAVAILABLE_TIMING_FLOOR_MS = 150;

/**
 * Holds every unavailable answer until the same moment, so its timing says
 * nothing about the cause. Work that overruns waits for the next step.
 */
export async function settleUnavailableTiming(
  startedAt: number,
): Promise<void> {
  const elapsed = performance.now() - startedAt;
  const steps = Math.max(1, Math.ceil(elapsed / UNAVAILABLE_TIMING_FLOOR_MS));
  const settlesAt = startedAt + steps * UNAVAILABLE_TIMING_FLOOR_MS;
  const remaining = settlesAt - performance.now();
  if (remaining > 2) await setTimeout(remaining - 2);
  // Timers drop fractions of a millisecond, which would let the original
  // difference through. The last stretch is timed exactly.
  while (performance.now() < settlesAt) await setImmediate();
}

function commonHeaders(contentType: string, length: number): Headers {
  return new Headers({
    "cache-control": "no-store",
    "content-length": String(length),
    "content-security-policy": CSP,
    "content-type": contentType,
    date: "Thu, 01 Jan 1970 00:00:00 GMT",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex, nofollow, noarchive",
    "x-content-type-options": "nosniff",
  });
}

export function unavailablePageResponse(
  includeBody: boolean,
  publicUrl?: string,
): Response {
  const page = unavailablePage(publicUrl);
  const headers = commonHeaders("text/html; charset=utf-8", page.length);
  // Preserve only a same-origin recovery path. Cross-origin requests still
  // receive no path-bearing referrer data.
  headers.set("referrer-policy", "same-origin");
  return new Response(includeBody ? new Uint8Array(page) : null, {
    status: 200,
    headers,
  });
}

export async function unavailableImageResponse(
  includeBody: boolean,
): Promise<Response> {
  imagePromise ??= readFile(
    path.resolve(process.cwd(), "runtime/assets/unavailable.png"),
  );
  const image = await imagePromise;
  return new Response(includeBody ? new Uint8Array(image) : null, {
    status: 200,
    headers: commonHeaders("image/png", image.length),
  });
}
