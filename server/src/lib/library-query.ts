import { plainSpaces } from "@/lib/names";
import type { FileMetadata, Role, Visibility } from "@/lib/types";

export type Kind = "image" | "video" | "other";

/** What the library is showing. Every field maps to one URL parameter. */
export interface LibraryQuery {
  /** Search text. With * ? or [ in it, it matches the whole name instead. */
  q: string;
  tag: string | null;
  untagged: boolean;
  kind: Kind | null;
  visibility: Visibility | null;
  archive: "tar.gz" | "none" | null;
  mine: boolean;
}

export const PAGE_SIZE = 120;

const KINDS = ["image", "video", "other"] as const;
const VISIBILITIES = ["public", "protected", "private"] as const;

export function defaultMine(role: Role): boolean {
  return role !== "admin";
}

export function parseLibraryQuery(
  params: URLSearchParams,
  role: Role,
): LibraryQuery {
  const scope = params.get("scope");
  // "everyone" is what links saved from the first console say.
  const everyones = scope === "all" || scope === "everyone";
  const tag = params.get("tag")?.trim() ?? "";
  const archive = params.get("archive");
  return {
    // "name" was a separate wildcard box before the two searches were merged.
    q: params.get("q") ?? params.get("name") ?? "",
    tag: tag === "" ? null : tag,
    untagged: tag === "" && params.get("untagged") === "1",
    kind: KINDS.find((kind) => kind === params.get("kind")) ?? null,
    visibility:
      VISIBILITIES.find((value) => value === params.get("visibility")) ?? null,
    archive: archive === "tar.gz" || archive === "none" ? archive : null,
    mine: scope === "mine" || (!everyones && defaultMine(role)),
  };
}

const LIBRARY_PARAMS = [
  "q",
  "name",
  "tag",
  "untagged",
  "kind",
  "visibility",
  "archive",
  "scope",
  "cursor",
  "prev",
  "sel",
];

/** Rewrites the library's own parameters and leaves any others alone. */
export function libraryHref(
  query: LibraryQuery,
  role: Role,
  selected: string | null = null,
  current: URLSearchParams = new URLSearchParams(),
): string {
  const params = new URLSearchParams(current);
  for (const name of LIBRARY_PARAMS) params.delete(name);
  if (query.q) params.set("q", query.q);
  if (query.tag) params.set("tag", query.tag);
  if (query.untagged) params.set("untagged", "1");
  if (query.kind) params.set("kind", query.kind);
  if (query.visibility) params.set("visibility", query.visibility);
  if (query.archive) params.set("archive", query.archive);
  // A role's default is never written, so a shared link does not carry it.
  if (query.mine !== defaultMine(role))
    params.set("scope", query.mine ? "mine" : "all");
  if (selected) params.set("sel", selected);
  const search = params.toString();
  return search ? `/files?${search}` : "/files";
}

/** Only * is special. Names often hold brackets and question marks. */
export function isPattern(q: string): boolean {
  return q.includes("*");
}

export function filesApiPath(
  query: LibraryQuery,
  cursor: string | null = null,
): string {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  const q = query.q.trim();
  if (isPattern(q)) params.set("name", q.replace(/[?[]/gu, "[$&]"));
  else if (q) params.set("q", q);
  if (query.tag) params.set("tag", query.tag);
  if (query.untagged) params.set("untagged", "true");
  if (query.kind) params.set("kind", query.kind);
  if (query.visibility) params.set("visibility", query.visibility);
  if (query.archive) params.set("archive", query.archive);
  if (query.mine) params.set("owner", "me");
  if (cursor) params.set("cursor", cursor);
  return `/api/files?${params.toString()}`;
}

export function tagsApiPath(mine: boolean): string {
  return mine ? "/api/tags?owner=me" : "/api/tags";
}

/** True when filters other than the tag or section narrow the list. */
export function isNarrowed(query: LibraryQuery, role: Role): boolean {
  return (
    query.q.trim() !== "" ||
    query.kind !== null ||
    query.visibility !== null ||
    query.archive !== null ||
    query.mine !== defaultMine(role)
  );
}

export function kindOf(mimeType: string): Kind {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  return "other";
}

/** The same names SQLite's GLOB finds: every letter as typed. */
function patternTest(pattern: string): (name: string) => boolean {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[\\^$.+?()[\]{}|/]/gu, "\\$&"))
    .join("[^]*");
  const expression = new RegExp(`^${source}$`, "u");
  return (name) => expression.test(name);
}

/** The same test the server applies, for filtering files already loaded. A file
 * can also be found by another name it goes by, which the server knows none
 * of. */
export function matcher(
  query: LibraryQuery,
  userId: string,
  aliasOf: (file: FileMetadata) => string = () => "",
): (file: FileMetadata) => boolean {
  const q = query.q.trim();
  const fits = isPattern(q) ? patternTest(q) : null;
  const needle = plainSpaces(q).toLocaleLowerCase("en-US");
  const tag = query.tag?.toLocaleLowerCase("en-US") ?? null;
  const tagMatches = (value: string) => value.toLocaleLowerCase("en-US");
  return (file) => {
    if (query.mine && file.owner_id !== userId) return false;
    if (query.untagged && file.tags.length > 0) return false;
    if (tag !== null && !file.tags.some((value) => tagMatches(value) === tag))
      return false;
    if (query.kind && kindOf(file.mime_type) !== query.kind) return false;
    if (query.visibility && file.visibility !== query.visibility) return false;
    if (query.archive === "tar.gz" && file.archive !== "tar.gz") return false;
    if (query.archive === "none" && file.archive !== null) return false;
    if (!q) return true;
    if (fits) return fits(file.name);
    return (
      plainSpaces(file.name).toLocaleLowerCase("en-US").includes(needle) ||
      file.tags.some((value) => tagMatches(value).includes(needle)) ||
      aliasOf(file).includes(needle)
    );
  };
}
