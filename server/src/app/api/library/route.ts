import { KEPT_FOR_THIS_SESSION } from "@/server/auth/http";
import { apiHeaders, errorResponse } from "@/server/files/http";
import { matchesIfNoneMatch } from "@/server/files/http-conditional";
import { requireApiContext } from "@/server/files/request";
import { ownerFilter } from "@/server/files/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const { service, principal } = await requireApiContext(request);
    const { etag, body } = await service.library.answer({
      access: { role: principal.role, userId: principal.userId },
      owner: ownerFilter(
        new URL(request.url).searchParams.get("owner"),
        principal.userId,
      ),
    });
    // Next compresses it on the way out, and drops an encoding set here.
    const headers = apiHeaders({
      "cache-control": "private, no-cache",
      etag,
      ...KEPT_FOR_THIS_SESSION,
    });
    return matchesIfNoneMatch(request, etag)
      ? new Response(null, { status: 304, headers })
      : new Response(body, { headers });
  } catch (error) {
    return errorResponse(error);
  }
}
