import type { Role } from "@/lib/types";

export const KEYS_PAGE_SIZE = 100;

export function allKeysApiPath(q: string, cursor: string | null): string {
  const params = new URLSearchParams();
  params.set("scope", "all");
  params.set("limit", String(KEYS_PAGE_SIZE));
  if (q) params.set("q", q);
  if (cursor) params.set("cursor", cursor);
  return `/api/api-keys?${params.toString()}`;
}

/** The request the keys page makes for a given URL. */
export function keysApiPath(params: URLSearchParams, role: Role): string {
  if (role !== "admin" || params.get("scope") === "mine")
    return "/api/api-keys";
  return allKeysApiPath(params.get("q")?.trim() ?? "", params.get("cursor"));
}
