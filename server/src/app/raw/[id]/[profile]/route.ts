import { AppError } from "@/server/files/errors";
import { errorResponse, notFound } from "@/server/files/http";
import { evaluatePreconditions } from "@/server/files/http-conditional";
import {
  DERIVATIVE_PROFILE_NAMES,
  type DerivativeProfileName,
} from "@/server/files/image-derivative-contract";
import { isAnimatedPng } from "@/server/files/preview";
import { parseRangeHeader } from "@/server/files/range";
import { getViewableFile, pictureCaching } from "@/server/files/request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string; profile: string }>;
}

function isProfile(value: string): value is DerivativeProfileName {
  return DERIVATIVE_PROFILE_NAMES.includes(value as DerivativeProfileName);
}

async function respond(
  request: Request,
  context: RouteContext,
  head: boolean,
): Promise<Response> {
  let sizeForRangeError: number | undefined;
  try {
    const { id, profile } = await context.params;
    const { service, file } = await getViewableFile(request, id);
    if (!isProfile(profile)) throw notFound();
    const derivative = await service.getDerivative(file.id, profile);
    if (!derivative) throw notFound();
    // The stored copy only has the first frame of a picture that moves.
    if (profile === "standard" && (await isAnimatedPng(service, file))) {
      const version = new URL(request.url).searchParams.get("v");
      const query = version ? `?v=${encodeURIComponent(version)}` : "";
      return new Response(null, {
        status: 302,
        headers: {
          location: `/raw/${file.id}${query}`,
          "cache-control": "no-store",
        },
      });
    }
    const bytes = await service.readDerivativeObject(derivative).catch(() => {
      throw notFound();
    });
    sizeForRangeError = derivative.size;
    const etag = `"sha256-${derivative.sha256}"`;
    const lastModified = new Date(derivative.createdAt);
    const precondition = evaluatePreconditions(request, etag, lastModified);
    const caching = await pictureCaching(
      request,
      service,
      derivative.storageKey,
    );
    const conditionalHeaders = new Headers({
      // A picture confirmed as unchanged stays kept. A refusal is not a picture.
      ...(precondition.status === 412
        ? { "cache-control": "no-store" }
        : caching),
      "accept-ranges": "bytes",
      etag,
      "last-modified": lastModified.toUTCString(),
      "x-content-type-options": "nosniff",
    });
    if (precondition.status) {
      return new Response(null, {
        status: precondition.status,
        headers: conditionalHeaders,
      });
    }
    const range = parseRangeHeader(
      precondition.allowRange ? request.headers.get("range") : null,
      derivative.size,
    );
    const contentLength = range ? range.end - range.start + 1 : derivative.size;
    const headers = new Headers({
      ...caching,
      "accept-ranges": "bytes",
      "content-length": String(contentLength),
      "x-file-length": String(contentLength),
      "content-security-policy":
        "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "content-type": "image/webp",
      etag,
      "last-modified": lastModified.toUTCString(),
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    });
    if (range) {
      headers.set(
        "content-range",
        `bytes ${range.start}-${range.end}/${derivative.size}`,
      );
    }
    return new Response(
      head ? null : range ? bytes.subarray(range.start, range.end + 1) : bytes,
      { status: range ? 206 : 200, headers },
    );
  } catch (error) {
    if (error instanceof AppError && error.status === 416) {
      const response = errorResponse(error);
      if (sizeForRangeError !== undefined) {
        response.headers.set("content-range", `bytes */${sizeForRangeError}`);
        response.headers.set("accept-ranges", "bytes");
      }
      return head
        ? new Response(null, {
            status: response.status,
            headers: response.headers,
          })
        : response;
    }
    const response = errorResponse(error);
    return head
      ? new Response(null, {
          status: response.status,
          headers: response.headers,
        })
      : response;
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
