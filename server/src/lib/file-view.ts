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

/** An address with the version in it can be kept by the browser for good. */
function versioned(path: string, file: FileMetadata): string {
  const version = file.stored_image?.version;
  return version ? `${path}?v=${version}` : path;
}

export function rawPath(file: FileMetadata): string {
  return versioned(`/raw/${file.id}`, file);
}

const COPIES = [
  { name: "thumbnail", width: 320 },
  { name: "small", width: 768 },
  { name: "standard", width: 1920 },
] as const;

type Copy = (typeof COPIES)[number]["name"];

export function copyPath(file: FileMetadata, copy: Copy): string {
  return versioned(`/raw/${file.id}/${copy}`, file);
}

/** Every stored size, for the browser to take the one that fits. */
export function copySet(file: FileMetadata): string | undefined {
  const full = file.stored_image?.width;
  if (!full) return undefined;
  const at = COPIES.findIndex(({ width }) => width >= full);
  return COPIES.slice(0, at === -1 ? undefined : at + 1)
    .map(
      ({ name, width }) => `${copyPath(file, name)} ${Math.min(width, full)}w`,
    )
    .join(", ");
}

/** How wide a picture is drawn, for the browser to choose a size by. A sharp
 * screen gets by with a little less than two pixels for each, which often
 * makes the difference between one stored size and one three times as large. */
export function sizesFor(width: number): string {
  return `(min-resolution: 1.5dppx) ${Math.ceil(width * 0.82)}px, ${Math.ceil(width)}px`;
}

export function thumbnailPath(file: FileMetadata): string | null {
  if (file.stored_image) return copyPath(file, "thumbnail");
  // Vector images have no stored copy, but small ones are cheap to show.
  return file.mime_type === "image/svg+xml" && file.size < 512 * 1024
    ? rawPath(file)
    : null;
}

/** The copy to look at. Null when only the original will do. */
export function largePath(file: FileMetadata): string | null {
  return file.stored_image && !MAYBE_ANIMATED.has(file.mime_type)
    ? copyPath(file, "standard")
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
  private: { short: "Only you", long: "Only you and admins" },
};

export const ACCESS_ORDER: Visibility[] = ["public", "protected", "private"];

/** Moves by itself, so it can play under the pointer. */
export function isAnimation(file: FileMetadata): boolean {
  return file.mime_type === "image/gif";
}

/** 0:05 or 1:02:03, cut off like the time a player shows. */
export function lengthLabel(seconds: number): string {
  const whole = seconds > 0 ? Math.max(1, Math.floor(seconds)) : 0;
  const minutes = Math.floor(whole / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return minutes < 60
    ? `${minutes}:${rest}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${rest}`;
}

export function accessPhrase(value: Visibility, isOwner: boolean): string {
  return value === "private" && !isOwner
    ? "Only the owner and admins"
    : ACCESS[value].long;
}
