export type Role = "admin" | "member";

export interface PublicUser {
  id: string;
  username: string;
  role: Role;
  active: boolean;
  created_at: string;
  updated_at: string;
  password_changed_at?: string;
  files_count?: number;
  api_keys_count?: number;
  sessions_count?: number;
  last_active_at?: string | null;
}

export interface ApiKeyMetadata {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  last_four: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  /** "pending" keys were created by phase 1 of the browser flow and never
   * authenticate; absent (legacy serializations) means active. */
  status?: "pending" | "active";
  pending_expires_at?: string | null;
}

export type Visibility = "public" | "protected" | "private";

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
  archive: "tar.gz" | null;
  created_at: string;
  updated_at: string;
  /** Size of the largest stored copy. Null when there is none (yet). The
   * version goes in a picture's address as `?v=`, which lets a signed-in
   * browser keep it. It changes whenever the stored copies are made again. */
  stored_image?: { width: number; height: number; version?: string } | null;
  /** Average colour of the picture, as #rrggbb. */
  color?: string | null;
  /** Seconds, for a video or sound whose length could be read. */
  duration?: number | null;
  /** Pixel size of the original image. Only on a single file's record. */
  dimensions?: { width: number; height: number } | null;
}

export interface TagSummary {
  name: string;
  count: number;
  bytes: number;
  last_uploaded_at: string;
}

export interface LibrarySummary {
  count: number;
  bytes: number;
  untagged: Omit<TagSummary, "name"> | null;
  /** Most recently used first. */
  tags: TagSummary[];
}

export interface FilePage {
  items: FileMetadata[];
  next_cursor: string | null;
}

/** The answer of /api/library. Each list under `files` has one entry per file,
 * newest first. `complete` is false when there are too many to send. */
export type LibraryResponse =
  | { v: 1; complete: false }
  | {
      v: 1;
      complete: true;
      tags: string[];
      types: string[];
      owners: string[];
      files: {
        id: string[];
        name: string[];
        size: number[];
        /** Position in `types`. */
        type: number[];
        /** Position in `owners`, or -1. */
        owner: number[];
        /** 0 public, 1 protected, 2 private. */
        access: number[];
        /** 1 for a .tar.gz of a folder. */
        archive: number[];
        /** Milliseconds since 1970. */
        created: number[];
        updated: number[];
        /** Positions in `tags`. */
        tags: number[][];
        /** Size of the largest stored copy, or 0. */
        width: number[];
        height: number[];
        /** Its version, or "". */
        version: string[];
        /** 0xRRGGBB, or -1. */
        color: number[];
        /** Milliseconds, or -1. */
        duration: number[];
      };
    };

export interface MeResponse {
  user: PublicUser | null;
  legacy_service_credential: boolean;
  role: Role;
  session?: { created_at: string; expires_at: string } | null;
}
