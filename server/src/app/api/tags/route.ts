import { json, errorResponse } from "@/server/files/http";
import { requireApiContext } from "@/server/files/request";
import { ownerFilter } from "@/server/files/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const { service, principal } = await requireApiContext(request);
    const summary = await service.repository.summary({
      access: { role: principal.role, userId: principal.userId },
      owner: ownerFilter(
        new URL(request.url).searchParams.get("owner"),
        principal.userId,
      ),
    });
    return json({
      count: summary.count,
      bytes: summary.bytes,
      untagged: summary.untagged
        ? {
            count: summary.untagged.count,
            bytes: summary.untagged.bytes,
            last_uploaded_at: summary.untagged.lastUploadedAt,
          }
        : null,
      tags: summary.tags.map((tag) => ({
        name: tag.name,
        count: tag.count,
        bytes: tag.bytes,
        last_uploaded_at: tag.lastUploadedAt,
      })),
    });
  } catch (error) {
    return errorResponse(error);
  }
}
