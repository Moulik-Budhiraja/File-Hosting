"use client";

import { createContext, useContext } from "react";

/**
 * The last answer to each API request, so a page that was just open shows
 * again at once and refreshes behind the scenes. Lives as long as one
 * signed-in identity and is only ever held in memory.
 */
export class ResponseCache {
  private readonly entries = new Map<string, { value: unknown; at: number }>();

  constructor(initial: Record<string, unknown> = {}, at = 0) {
    for (const [path, value] of Object.entries(initial))
      this.entries.set(path, { value, at });
  }

  get<T>(path: string): T | undefined {
    return this.entries.get(path)?.value as T | undefined;
  }

  /** True when the answer is recent enough that asking again is pointless. */
  isFresh(path: string, maximumAgeMs = 5_000): boolean {
    const entry = this.entries.get(path);
    return entry !== undefined && Date.now() - entry.at < maximumAgeMs;
  }

  /** When the answer came, or 0 without one. */
  loadedAt(path: string): number {
    return this.entries.get(path)?.at ?? 0;
  }

  set(path: string, value: unknown): void {
    this.entries.set(path, { value, at: Date.now() });
  }

  delete(path: string): void {
    this.entries.delete(path);
  }
}

const EMPTY = new ResponseCache();
EMPTY.set = () => undefined;

export const ResponseCacheContext = createContext<ResponseCache>(EMPTY);

export function useResponseCache(): ResponseCache {
  return useContext(ResponseCacheContext);
}
