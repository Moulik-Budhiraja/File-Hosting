import type {
  FileMetadata,
  LibraryResponse,
  LibrarySummary,
  TagSummary,
  Visibility,
} from "@/lib/types";

export const LIBRARY_PATH = "/api/library";

const ACCESS: Visibility[] = ["public", "protected", "private"];

type Complete = Extract<LibraryResponse, { complete: true }>;

export function asLibrary(value: unknown): LibraryResponse | null {
  return (value as LibraryResponse | undefined)?.v === 1
    ? (value as LibraryResponse)
    : null;
}

/**
 * Turns the columns the server sends into records. A record already here that
 * nothing happened to is kept as it is, so what shows it has nothing to redo.
 */
export function readLibrary(
  { tags, types, owners, files }: Complete,
  origin: string,
  known: (id: string) => FileMetadata | null = () => null,
): FileMetadata[] {
  return files.id.map((id, at) => {
    const old = known(id);
    const updated = new Date(files.updated[at]!).toISOString();
    const version = files.version[at]!;
    const color =
      files.color[at]! < 0
        ? null
        : `#${files.color[at]!.toString(16).padStart(6, "0")}`;
    const duration =
      files.duration[at]! < 0 ? null : files.duration[at]! / 1000;
    if (
      old?.updated_at === updated &&
      (old.stored_image?.version ?? "") === version &&
      (old.stored_image?.width ?? 0) === files.width[at] &&
      old.color === color &&
      old.duration === duration
    )
      return old;
    return {
      // Only a single file's record has these, once it was opened.
      sha256: old?.sha256 ?? "",
      dimensions: old?.dimensions,
      id,
      name: files.name[at]!,
      size: files.size[at]!,
      mime_type: types[files.type[at]!]!,
      visibility: ACCESS[files.access[at]!]!,
      owner_id: owners[files.owner[at]!] ?? null,
      tags: files.tags[at]!.map((position) => tags[position]!),
      preview_url: `${origin}/${id}`,
      raw_url: `${origin}/raw/${id}`,
      archive: files.archive[at] ? "tar.gz" : null,
      created_at: new Date(files.created[at]!).toISOString(),
      updated_at: updated,
      stored_image: files.width[at]
        ? { width: files.width[at], height: files.height[at]!, version }
        : null,
      color,
      duration,
    };
  });
}

/** Counts per tag, for files that run from the newest to the oldest. */
export function summarise(files: FileMetadata[]): LibrarySummary {
  const tags = new Map<string, TagSummary>();
  let bytes = 0;
  let untagged: LibrarySummary["untagged"] = null;
  for (const { size, created_at: at, tags: names } of files) {
    bytes += size;
    if (names.length === 0) {
      untagged ??= { count: 0, bytes: 0, last_uploaded_at: at };
      untagged.count += 1;
      untagged.bytes += size;
    }
    for (const name of names) {
      let tag = tags.get(name);
      if (!tag) {
        tag = { name, count: 0, bytes: 0, last_uploaded_at: at };
        tags.set(name, tag);
      }
      tag.count += 1;
      tag.bytes += size;
    }
  }
  return { count: files.length, bytes, untagged, tags: [...tags.values()] };
}
