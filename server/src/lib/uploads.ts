import { notifyUnauthorized, sessionCertain, sessionNow } from "@/lib/api";
import type { FileMetadata, Visibility } from "@/lib/types";

export type UploadState = "waiting" | "sending" | "done" | "failed";

export interface Upload {
  id: number;
  file: File;
  name: string;
  tags: string[];
  visibility: Visibility;
  state: UploadState;
  sent: number;
  /** What went wrong, and whether sending again is safe to offer. */
  problem: string | null;
  retry: boolean;
  /** Nobody knows whether it was stored. */
  unsure: boolean;
}

export interface UploadRequest {
  file: File;
  name: string;
}

const PARALLEL = 3;

function uploadPath(upload: Upload): string {
  const params = new URLSearchParams({ name: upload.name });
  params.set("visibility", upload.visibility);
  for (const tag of upload.tags) params.append("tag", tag);
  return `/api/files?${params.toString()}`;
}

function messageFrom(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } };
    const message = parsed.error?.message;
    return typeof message === "string" ? message : null;
  } catch {
    return null;
  }
}

/** Those with uploads that are not stored, or not known to be. */
const unfinished = new Set<UploadQueue>();

export function uploadsAreUnfinished(): boolean {
  return unfinished.size > 0;
}

export function uploadsAreRunning(): boolean {
  return [...unfinished].some((queue) => queue.active);
}

/** Sends files a few at a time and reports progress as they go. */
export class UploadQueue {
  private uploads: readonly Upload[] = [];
  private readonly requests = new Map<number, XMLHttpRequest>();
  private readonly listeners = new Set<() => void>();
  private nextId = 1;

  constructor(
    private readonly onStored: (file: FileMetadata) => void,
    /** An upload ended without an answer, so its file may be there. */
    private readonly onUnsure: () => void,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): readonly Upload[] => this.uploads;

  private commit(uploads: readonly Upload[]): void {
    this.uploads = uploads;
    if (uploads.some((upload) => upload.state !== "done")) unfinished.add(this);
    else unfinished.delete(this);
    for (const listener of this.listeners) listener();
  }

  private patch(id: number, change: Partial<Upload>): void {
    this.commit(
      this.uploads.map((upload) =>
        upload.id === id ? { ...upload, ...change } : upload,
      ),
    );
  }

  add(requests: UploadRequest[], tags: string[], visibility: Visibility): void {
    // A new set clears the last one's finished rows, but not what failed.
    const kept = this.active
      ? this.uploads
      : this.uploads.filter((upload) => upload.state === "failed");
    this.commit([
      ...kept,
      ...requests.map(({ file, name }) => ({
        id: this.nextId++,
        file,
        name,
        tags,
        visibility,
        state: "waiting" as const,
        sent: 0,
        problem: null,
        retry: false,
        unsure: false,
      })),
    ]);
    this.pump();
  }

  get active(): boolean {
    return this.uploads.some(
      (upload) => upload.state === "waiting" || upload.state === "sending",
    );
  }

  retry(id: number): void {
    this.patch(id, {
      state: "waiting",
      sent: 0,
      problem: null,
      retry: false,
      unsure: false,
    });
    this.pump();
  }

  /** Stops what is left. Files already stored stay stored, and one that was
   * on its way can still turn out to be. */
  cancel(): void {
    const sending = this.requests.size > 0;
    this.stop();
    if (sending) this.onUnsure();
  }

  stop(): void {
    const requests = [...this.requests.values()];
    this.commit(
      this.uploads.filter(
        (upload) => upload.state === "done" || upload.state === "failed",
      ),
    );
    this.requests.clear();
    for (const request of requests) request.abort();
    if (this.uploads.every((upload) => upload.state === "done"))
      this.commit([]);
  }

  clear(): void {
    if (!this.active) this.commit([]);
  }

  private pump(): void {
    while (this.requests.size < PARALLEL) {
      const next = this.uploads.find((upload) => upload.state === "waiting");
      if (!next) return;
      this.send(next);
    }
  }

  private send(upload: Upload): void {
    const request = new XMLHttpRequest();
    this.requests.set(upload.id, request);
    this.patch(upload.id, { state: "sending" });
    const settle = (change: Partial<Upload>) => {
      if (this.requests.get(upload.id) !== request) return;
      this.requests.delete(upload.id);
      this.patch(upload.id, change);
      this.pump();
    };
    const fail = (problem: string, retry: boolean) =>
      settle({ state: "failed", problem, retry });
    const unsure = (problem: string) => {
      settle({ state: "failed", problem, retry: true, unsure: true });
      this.onUnsure();
    };
    request.upload.onprogress = (event) => {
      if (this.requests.get(upload.id) === request)
        this.patch(upload.id, { sent: event.loaded });
    };
    request.onload = () => {
      if (request.status === 201) {
        try {
          this.onStored(JSON.parse(request.responseText) as FileMetadata);
        } catch {
          // The file is stored. The list picks it up on its next refresh.
        }
        settle({ state: "done", sent: upload.file.size });
        return;
      }
      const message = messageFrom(request.responseText);
      if (request.status === 401) {
        fail("Your session expired. Sign in and upload it again.", true);
        notifyUnauthorized(asked);
      } else if (request.status === 413) {
        fail("Too large", false);
      } else if (request.status === 507) {
        fail("Server is out of space", true);
      } else if (message) {
        fail(message, true);
      } else if (request.status < 500) {
        fail("Not stored", true);
      } else {
        unsure("Unconfirmed. Check the list before retrying.");
      }
    };
    request.onerror = () =>
      unsure("Connection lost. Check the list before retrying.");
    let asked = 0;
    const start = () => {
      if (this.requests.get(upload.id) !== request) return;
      asked = sessionNow();
      request.open("POST", uploadPath(upload));
      request.setRequestHeader(
        "content-type",
        upload.file.type || "application/octet-stream",
      );
      request.send(upload.file);
    };
    const wait = sessionCertain();
    if (wait) wait.then(start, () => fail("Connection lost", true));
    else start();
  }

  dispose(): void {
    unfinished.delete(this);
    const requests = [...this.requests.values()];
    this.requests.clear();
    for (const request of requests) request.abort();
  }
}
