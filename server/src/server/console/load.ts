import { cookies, headers } from "next/headers";
import { cache } from "react";

import { GET as getMe } from "@/app/api/auth/me/route";
import { GET as getFiles } from "@/app/api/files/route";
import { GET as getFile } from "@/app/api/files/[id]/route";
import { GET as getKeys } from "@/app/api/api-keys/route";
import { GET as getLibrary } from "@/app/api/library/route";
import { GET as getSystem } from "@/app/api/system/route";
import { GET as getTags } from "@/app/api/tags/route";
import { GET as getUsers } from "@/app/api/users/route";
import {
  LAYOUT_COOKIE,
  TIME_ZONE_COOKIE,
  WIDTH_COOKIE,
  type ConsoleData,
} from "@/lib/console-data";
import { keysApiPath } from "@/lib/keys-query";
import { LIBRARY_PATH } from "@/lib/library-index";
import {
  filesApiPath,
  parseLibraryQuery,
  tagsApiPath,
} from "@/lib/library-query";
import type { FileMetadata, MeResponse, Role } from "@/lib/types";
import { getFileService } from "@/server/files/singleton";

export type ConsoleSection =
  "files" | "tags" | "account" | "keys" | "users" | "system";

type SearchParams = Record<string, string | string[] | undefined>;

function toUrlParams(search: SearchParams): URLSearchParams {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(search)) {
    for (const entry of Array.isArray(value) ? value : [value])
      if (entry !== undefined) params.append(name, entry);
  }
  return params;
}

function validTimeZone(value: string | undefined): string {
  if (!value) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return "UTC";
  }
}

/** The width this browser last had, or the usual one for its kind. */
function lastWidth(value: string | undefined, userAgent: string): number {
  const width = Number(value);
  if (Number.isInteger(width) && width >= 200 && width <= 10_000) return width;
  return /\bMobile\b/u.test(userAgent) ? 366 : 1392;
}

/** The requests a section would otherwise make once its scripts had run. */
function sectionPaths(
  section: ConsoleSection,
  role: Role,
  params: URLSearchParams,
): string[] {
  if (section === "files") {
    const query = parseLibraryQuery(params, role);
    const selected = params.get("sel");
    return [
      filesApiPath(query),
      tagsApiPath(query.mine),
      ...(selected && /^[0-9A-Za-z]{7}$/u.test(selected)
        ? [`/api/files/${selected}`]
        : []),
      ...(role === "admin" ? ["/api/users"] : []),
    ];
  }
  if (section === "tags")
    return [LIBRARY_PATH, ...(role === "admin" ? ["/api/users"] : [])];
  if (section === "keys") return [keysApiPath(params, role)];
  if (section === "users") return role === "admin" ? ["/api/users"] : [];
  if (section === "system")
    return role === "admin" ? ["/api/system", tagsApiPath(false)] : [];
  return [];
}

/**
 * Answers a page's first API requests on the server, through the same route
 * handlers the browser would call, so access rules cannot drift apart.
 */
export function loadConsole(
  section: ConsoleSection,
  search: SearchParams,
): Promise<ConsoleData> {
  return load(section, toUrlParams(search).toString());
}

/** Names the browser tab after the open file, as the library does later. */
export function titleOf({ href, responses }: ConsoleData): string {
  const params = new URLSearchParams(href.split("?")[1]);
  const open = responses[`/api/files/${params.get("sel")}`] as
    FileMetadata | undefined;
  const tag = params.get("tag")?.trim();
  return open?.name ?? (tag === undefined || tag === "" ? "Files" : tag);
}

// Once per request, for the page and for its title.
const load = cache(async function load(
  section: ConsoleSection,
  query: string,
): Promise<ConsoleData> {
  const params = new URLSearchParams(query);
  const [jar, sent] = await Promise.all([cookies(), headers()]);
  const base: ConsoleData = {
    href: `/${section}${query ? `?${query}` : ""}`,
    me: null,
    signedOut: false,
    responses: {},
    now: Date.now(),
    timeZone: validTimeZone(jar.get(TIME_ZONE_COOKIE)?.value),
    layout: jar.get(LAYOUT_COOKIE)?.value === "list" ? "list" : "grid",
    width: lastWidth(
      jar.get(WIDTH_COOKIE)?.value,
      sent.get("user-agent") ?? "",
    ),
    origin: "",
  };
  try {
    const { config } = await getFileService();
    base.origin = new URL(config.publicUrl).origin;
    const forwarded = new Headers();
    const cookie = sent.get("cookie");
    if (cookie) forwarded.set("cookie", cookie);
    const requestFor = (path: string) =>
      new Request(new URL(path, config.publicUrl), { headers: forwarded });

    const meResponse = await getMe(requestFor("/api/auth/me"));
    if (meResponse.status === 401) return { ...base, signedOut: true };
    if (!meResponse.ok) return base;
    const me = (await meResponse.json()) as MeResponse;

    const answer = (path: string): Promise<Response> => {
      const request = requestFor(path);
      const name = path.split("?")[0]!;
      if (name === "/api/files") return getFiles(request);
      if (name === LIBRARY_PATH) return getLibrary(request);
      if (name === "/api/tags") return getTags(request);
      if (name === "/api/users") return getUsers(request);
      if (name === "/api/system") return getSystem(request);
      if (name === "/api/api-keys") return getKeys(request);
      return getFile(request, {
        params: Promise.resolve({ id: name.slice("/api/files/".length) }),
      });
    };
    const responses: Record<string, unknown> = {};
    await Promise.all(
      sectionPaths(section, me.role, params).map(async (path) => {
        const response = await answer(path);
        // A failure is left out, so the browser asks again and shows why.
        if (response.ok) responses[path] = await response.json();
      }),
    );
    return { ...base, me, responses };
  } catch {
    return base;
  }
});
