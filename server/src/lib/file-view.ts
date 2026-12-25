import { kindOf } from "@/lib/library-query";
import {
  IMAGE_SOURCE_MAX_BYTES,
  STILL_SOURCE_MAX_BYTES,
} from "@/lib/preview-limits";
import type { FileMetadata, Visibility } from "@/lib/types";

const RASTER = new Set([
  "image/avif",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/jpeg",
  "image/png",
  "image/tiff",
  "image/webp",
]);

// These can move, and a stored copy only holds their first frame.
const MAYBE_ANIMATED = new Set(["image/gif", "image/webp", "image/apng"]);

export function rawPath(file: FileMetadata): string {
  return `/raw/${file.id}`;
}

export function thumbnailPath(file: FileMetadata): string | null {
  if (file.stored_image) return `/raw/${file.id}/thumbnail`;
  // Vector images have no stored copy, but small ones are cheap to show.
  return file.mime_type === "image/svg+xml" && file.size < 512 * 1024
    ? rawPath(file)
    : null;
}

/** The copy to look at. Null when only the original will do. */
export function largePath(file: FileMetadata): string | null {
  return file.stored_image && !MAYBE_ANIMATED.has(file.mime_type)
    ? `/raw/${file.id}/standard`
    : null;
}

/** A stored copy is made shortly after upload, so it is worth asking again. */
export function awaitsThumbnail(file: FileMetadata, now: number): boolean {
  return (
    !file.stored_image &&
    now - Date.parse(file.created_at) < 10 * 60_000 &&
    (RASTER.has(file.mime_type)
      ? file.size <= IMAGE_SOURCE_MAX_BYTES
      : file.size <= STILL_SOURCE_MAX_BYTES &&
        (kindOf(file.mime_type) === "video" ||
          file.mime_type === "application/pdf"))
  );
}

export function extensionOf(
  file: Pick<FileMetadata, "name" | "mime_type"> & Partial<FileMetadata>,
): string {
  if (file.archive === "tar.gz") return "TAR";
  const match = /\.([0-9a-z]{1,5})$/iu.exec(file.name);
  if (match) return match[1]!.toUpperCase();
  if (file.mime_type.startsWith("text/")) return "TXT";
  // Technical names, such as octet-stream, would mean nothing on an icon.
  const known = /^[a-z]+\/(?:x-)?([a-z0-9]{2,4})(?:\+[a-z]+)?$/u.exec(
    file.mime_type,
  );
  return known ? known[1]!.toUpperCase() : "";
}

export function isTextFile(file: FileMetadata): boolean {
  const type = file.mime_type;
  return (
    type.startsWith("text/") ||
    type === "application/json" ||
    type === "application/xml" ||
    type.endsWith("+json") ||
    (type.endsWith("+xml") && type !== "image/svg+xml")
  );
}

export const ACCESS: Record<Visibility, { short: string; long: string }> = {
  public: { short: "Anyone", long: "Anyone with the link" },
  protected: { short: "Signed in", long: "Anyone signed in" },
  private: { short: "Private", long: "Only you and admins" },
};

export const ACCESS_ORDER: Visibility[] = ["public", "protected", "private"];

export function accessPhrase(value: Visibility, isOwner: boolean): string {
  return value === "private" && !isOwner
    ? "Only the owner and admins"
    : ACCESS[value].long;
}
