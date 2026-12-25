import { Readable } from "node:stream";

import { AppError } from "@/server/files/errors";
import { errorResponse } from "@/server/files/http";
import { matchesIfNoneMatch } from "@/server/files/http-conditional";
import { parseRangeHeader } from "@/server/files/range";
import { getViewableFile, pictureCaching } from "@/server/files/request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/gu, "_");
  const encoded = encodeURIComponent(name).replace(
    /[!'()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `inline; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

async function respond(
  request: Request,
  context: RouteContext,
  head: boolean,
): Promise<Response> {
  let sizeForRangeError: number | undefined;
  try {
    const { service, file } = await getViewableFile(
      request,
      (await context.params).id,
    );
    const stored = await service.getDerivative(file.id, "standard");
    const caching = await pictureCaching(request, service, stored?.storageKey);
    const etag = `"sha256-${file.sha256}"`;
    // A browser that keeps it asks again after its cookies changed.
    if (matchesIfNoneMatch(request, etag))
      return new Response(null, {
        status: 304,
        headers: { ...caching, etag, "x-content-type-options": "nosniff" },
      });
    sizeForRangeError = file.size;
    const range = parseRangeHeader(request.headers.get("range"), file.size);
    const contentLength = range ? range.end - range.start + 1 : file.size;
    const frameAncestors =
      file.mimeType === "application/pdf" ? "'self'" : "'none'";
    const headers = new Headers({
      ...caching,
      "accept-ranges": "bytes",
      "content-disposition": contentDisposition(file.name),
      "content-length": String(contentLength),
      "x-file-length": String(contentLength),
      "content-security-policy": `sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ${frameAncestors}`,
      "content-type": file.mimeType,
      etag,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    });
    if (range)
      headers.set(
        "content-range",
        `bytes ${range.start}-${range.end}/${file.size}`,
      );
    if (head || file.size === 0) {
      return new Response(null, { status: range ? 206 : 200, headers });
    }
    const stream = Readable.from(
      await service.trackedDownloadStream(file, range?.start, range?.end),
    );
    return new Response(
      Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>,
      { status: range ? 206 : 200, headers },
    );
  } catch (error) {
    if (error instanceof AppError && error.status === 416) {
      const response = errorResponse(error);
      if (sizeForRangeError !== undefined) {
        response.headers.set("content-range", `bytes */${sizeForRangeError}`);
        response.headers.set("accept-ranges", "bytes");
      }
      return response;
    }
    return errorResponse(error);
  }
}

export function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  return respond(request, context, false);
}

export function HEAD(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  return respond(request, context, true);
}
