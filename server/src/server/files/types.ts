export const BASE62_ID_PATTERN = /^[0-9A-Za-z]{7}$/;

export type Visibility = "public" | "protected" | "private";
export type AccessRole = "anonymous" | "admin" | "member";
export interface AccessScope {
  role: AccessRole;
  userId: string | null;
}
export type ArchiveType = "tar.gz" | null;

export interface StoredFile {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  sha256: string;
  visibility: Visibility;
  ownerId: string | null;
  storageKey: string;
  archive: ArchiveType;
  createdAt: string;
  updatedAt: string;
  tags: string[];
}

export interface FileMetadata {
  id: string;
  name: string;
  size: number;
  mime_type: string;
  sha256: string;
  visibility: Visibility;
  owner_id: string | null;
  tags: string[];
  preview_url: string;
  raw_url: string;
  archive: ArchiveType;
  created_at: string;
  updated_at: string;
  stored_image?: StoredImage | null;
  color?: string | null;
  duration?: number | null;
}

export const FILE_KINDS = ["image", "video", "other"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

export interface ImageSize {
  width: number;
  height: number;
}

/** The largest stored copy. Its version changes whenever they are made again. */
export interface StoredImage extends ImageSize {
  version: string;
}

/** What a list can show of a file before the file itself arrives. */
export interface FileMedia {
  storedImage: StoredImage | null;
  /** Average colour of the picture, as 0xRRGGBB. */
  color: number | null;
  durationMs: number | null;
}

/** What reading a file or its stored copies has turned up. */
export interface MediaFindings {
  fileId: string;
  /** The stored copy it was read from says when to read again. */
  color?: { value: number | null; from: string };
  duration?: { ms: number | null };
  /** When to try again, if something could not be read. */
  retryAt?: string;
}

/** A file with something left to read. */
export interface UnreadMedia {
  fileId: string;
  storageKey: string;
  /** The stored copy that still has to give its colour. */
  thumbnail: { storageKey: string; size: number; sha256: string } | null;
  wantsDuration: boolean;
  /** How often reading it has failed. */
  attempts: number;
}

export interface TagSummary {
  name: string;
  count: number;
  bytes: number;
  lastUploadedAt: string;
}

export interface LibrarySummary {
  count: number;
  bytes: number;
  untagged: Omit<TagSummary, "name"> | null;
  /** Most recently used first. */
  tags: TagSummary[];
}

export interface ListFilesOptions {
  q?: string;
  name?: string;
  tags: string[];
  untagged?: boolean;
  kind?: FileKind;
  visibility?: Visibility;
  archive?: "tar.gz" | "none";
  /** Restrict to files owned by this user id — applied in SQL before
   * cursor pagination so filtered pages and empties are truthful. */
  owner?: string;
  limit: number;
  cursor?: { createdAt: string; id: string };
  access?: AccessScope;
}

export interface ListFilesResult {
  files: StoredFile[];
  media: Map<string, FileMedia>;
  nextCursor: string | null;
}

export interface UploadOptions {
  name: string;
  tags: string[];
  visibility: Visibility;
  ownerId?: string | null;
  archive: ArchiveType;
  mimeType?: string;
  contentLength?: number;
  authorizeFinalize?: () => Promise<void> | void;
}

export type TagOperation = "add" | "remove" | "set";
