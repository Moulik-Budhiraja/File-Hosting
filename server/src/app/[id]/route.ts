import { authenticate, sentSession } from "@/server/auth/http";
import { notFound } from "@/server/files/http";
import {
  comparisonOf,
  previewPolicy,
  renderPreview,
  type Comparison,
  type PageExtras,
} from "@/server/files/preview";

import { getViewableFile } from "@/server/files/request";
import {
  captureSourceIdentity,
  sourceIdentityMatches,
  type SourceIdentity,
} from "@/server/files/source-state";
import {
  buildUnfurlModel,
  publicUnfurlRevisionMatches,
  renderUnfurlHead,
} from "@/server/files/unfurl";
import { readUnfurlArtifact } from "@/server/files/preview-artifact";
import type { FileService } from "@/server/files/service";
import type { StoredFile } from "@/server/files/types";
import {
  settleUnavailableTiming,
  unavailablePageResponse,
} from "../../server/files/unavailable";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface Opened {
  service: FileService;
  file: StoredFile;
  identity: SourceIdentity;
}

/** What every id in a link goes through before anything of its file shows. */
async function openFile(request: Request, id: string): Promise<Opened> {
  const { service, file } = await getViewableFile(request, id);
  const identity = await captureSourceIdentity(service, file);
  if (!identity) throw notFound();
  return { service, file, identity };
}

/** Whether what was read while the page was made is still what is there. */
async function isUnchanged({
  service,
  file,
  identity,
}: Opened): Promise<boolean> {
  if (
    file.visibility === "public" &&
    !publicUnfurlRevisionMatches(file, await service.get(file.id))
  )
    return false;
  return sourceIdentityMatches(service, file, identity);
}

/** The picture a link wants compared. Null for every reason not to. */
async function openBefore(
  request: Request,
  asked: string[],
  { service, file }: Opened,
): Promise<(Opened & { comparison: Comparison }) | null> {
  const [id] = asked;
  if (asked.length !== 1 || !id || !/^[0-9A-Za-z]{7}$/u.test(id)) return null;
  if (id === file.id) return null;
  try {
    const before = await openFile(request, id);
    const comparison = await comparisonOf(service, file, before.file);
    return comparison && { ...before, comparison };
  } catch {
    return null;
  }
}

/**
 * Whether a browser may have left the cookie of a signed-in person out. It
 * does when a link on another site opens the page, and WebKit also does on the
 * way back or forward to it. That looks like an address someone typed, except
 * that other browsers say so when it was a person.
 */
function mayBeSignedIn(request: Request): boolean {
  const from = request.headers.get("sec-fetch-site");
  const wentBack = from === "none" && !request.headers.has("sec-fetch-user");
  return (from === "cross-site" || wentBack) && !sentSession(request);
}

/** The same for a page that is there. WebKit calls a reload the page's own. */
function mayBeInLibrary(request: Request): boolean {
  return (
    mayBeSignedIn(request) ||
    (request.headers.get("sec-fetch-site") === "same-origin" &&
      !sentSession(request))
  );
}

async function libraryExtras(
  request: Request,
  service: FileService,
): Promise<PageExtras> {
  // Looking at a link is no reason to keep someone signed in for longer.
  const principal = await authenticate(request, service, {
    slideSession: false,
  });
  // An API key opens files, but the library asks for a password.
  if (principal) return { inLibrary: principal.source === "session" };
  return { asksAgain: mayBeInLibrary(request) };
}

async function responseFor(
  request: Request,
  context: RouteContext,
  includeBody: boolean,
): Promise<Response> {
  const startedAt = performance.now();
  try {
    const opened = await openFile(request, (await context.params).id);
    const { service, file } = opened;
    const asked = new URL(request.url).searchParams.getAll("before");
    const [library, before] = await Promise.all([
      libraryExtras(request, service),
      openBefore(request, asked, opened),
    ]);
    const ready =
      file.visibility === "public" &&
      (await service.repository.getUnfurlArtifactJob(file.id))?.status ===
        "complete";
    const artifact = ready ? await readUnfurlArtifact(service, file) : null;
    const unfurlHead =
      file.visibility === "public"
        ? renderUnfurlHead(
            await buildUnfurlModel(service, file, artifact?.preview, false),
          )
        : "";
    const render = (extras: PageExtras) =>
      renderPreview(
        service,
        file,
        unfurlHead,
        artifact?.preview,
        file.visibility !== "public" || Boolean(artifact),
        extras,
      );
    let extras: PageExtras = { ...library, before: before?.comparison };
    let html = await render(extras);
    if (before && !(await isUnchanged(before))) {
      extras = library;
      html = await render(extras);
    }
    if (!(await isUnchanged(opened))) throw notFound();
    // How long it took to refuse the other picture must not say why.
    if (asked.length > 0 && !extras.before)
      await settleUnavailableTiming(startedAt);
    return new Response(includeBody ? html : null, {
      headers: {
        "cache-control": "no-store",
        "content-security-policy": previewPolicy(extras),
        "content-type": "text/html; charset=utf-8",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    await settleUnavailableTiming(startedAt);
    // The second time it is the page itself that asks, so there is no third.
    return unavailablePageResponse(
      includeBody,
      undefined,
      mayBeSignedIn(request),
    );
  }
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  return responseFor(request, context, true);
}

export async function HEAD(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  return responseFor(request, context, false);
}
