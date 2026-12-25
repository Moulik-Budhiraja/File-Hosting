export const DERIVATIVE_REVISION = "image-derivatives-v1" as const;

export const DERIVATIVE_PROFILES = Object.freeze({
  thumbnail: Object.freeze({
    maxWidth: 320,
    quality: 78,
    maxBytes: 256 * 1024,
  }),
  small: Object.freeze({ maxWidth: 768, quality: 82, maxBytes: 1024 * 1024 }),
  standard: Object.freeze({
    maxWidth: 1920,
    quality: 88,
    maxBytes: 2 * 1024 * 1024,
  }),
});

export type DerivativeProfileName = keyof typeof DERIVATIVE_PROFILES;
export const DERIVATIVE_PROFILE_NAMES = Object.freeze(
  Object.keys(DERIVATIVE_PROFILES) as DerivativeProfileName[],
);

/** Tells one making of a file's stored copies from the next. They are all
 * written under the id of the attempt that made them. */
export function derivativeVersion(storageKey: string): string {
  return storageKey.split("/").at(-2)?.slice(0, 8) ?? "";
}

export const DERIVATIVE_IMAGE_MIME_TYPES: readonly string[] = Object.freeze([
  "image/avif",
  "image/gif",
  "image/heic",
  "image/heif",
  "image/jpeg",
  "image/png",
  "image/tiff",
  "image/webp",
]);

/** The preview extractor returns no still for a source above this size. */
export { STILL_SOURCE_MAX_BYTES } from "@/lib/preview-limits";

/** Videos and PDFs are encoded from an extracted frame or first page. */
export function needsExtractedStill(mimeType: string): boolean {
  return mimeType === "application/pdf" || mimeType.startsWith("video/");
}

export function hasStoredDerivatives(mimeType: string): boolean {
  return (
    DERIVATIVE_IMAGE_MIME_TYPES.includes(mimeType) ||
    needsExtractedStill(mimeType)
  );
}

/**
 * TypeScript shares its .ts ending with a video format, and browsers and MIME
 * tables both pick the video. Unlike text, every video has zero bytes.
 */
export function actualMimeType(mimeType: string, hasZeroByte: boolean): string {
  return mimeType === "video/mp2t" && !hasZeroByte
    ? "text/x-typescript"
    : mimeType;
}
