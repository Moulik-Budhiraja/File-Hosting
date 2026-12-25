import { cookies, headers } from "next/headers";

import { GET as getMe } from "@/app/api/auth/me/route";
import { GET as getFiles } from "@/app/api/files/route";
import { GET as getFile } from "@/app/api/files/[id]/route";
import { GET as getKeys } from "@/app/api/api-keys/route";
import { GET as getSystem } from "@/app/api/system/route";
import { GET as getTags } from "@/app/api/tags/route";
import { GET as getUsers } from "@/app/api/users/route";
import {
  LAYOUT_COOKIE,
  TIME_ZONE_COOKIE,
  type ConsoleData,
} from "@/lib/console-data";
import { keysApiPath } from "@/lib/keys-query";
import {
  filesApiPath,
  parseLibraryQuery,
  tagsApiPath,
} from "@/lib/library-query";
import type { MeResponse, Role } from "@/lib/types";
import { getFileService } from "@/server/files/singleton";

export type ConsoleSection = "files" | "account" | "keys" | "users" | "system";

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
export async function loadConsole(
  section: ConsoleSection,
  search: SearchParams,
): Promise<ConsoleData> {
  const params = toUrlParams(search);
  const query = params.toString();
  const jar = await cookies();
  const base: ConsoleData = {
    href: `/${section}${query ? `?${query}` : ""}`,
    me: null,
    signedOut: false,
    responses: {},
    now: Date.now(),
    timeZone: validTimeZone(jar.get(TIME_ZONE_COOKIE)?.value),
    layout: jar.get(LAYOUT_COOKIE)?.value === "list" ? "list" : "grid",
  };
  try {
    const { config } = await getFileService();
    const forwarded = new Headers();
    const cookie = (await headers()).get("cookie");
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
}
