import { apiFetch, isApiError, sessionNow } from "@/lib/api";
import {
  filesApiPath,
  matcher,
  tagsApiPath,
  type LibraryQuery,
} from "@/lib/library-query";
import type { ResponseCache } from "@/lib/response-cache";
import type {
  FileMetadata,
  FilePage,
  LibrarySummary,
  PublicUser,
} from "@/lib/types";

export interface LibraryView {
  items: FileMetadata[];
  /** The server has answered for exactly this query. */
  settled: boolean;
  /** More files exist past the ones loaded. */
  more: boolean;
  loadingMore: boolean;
  failed: boolean;
}

interface Entry {
  query: LibraryQuery;
  items: FileMetadata[];
  nextCursor: string | null;
  /** The newest file the server listed when this was last loaded. */
  top?: FileMetadata;
  /** The last file of the pages loaded, wherever it is now. */
  bottom?: FileMetadata;
  loadedAt: number;
  loadingMore: boolean;
  failed: boolean;
  request: AbortController | null;
  /** What is on its way is too old already, so it is asked for once more. */
  again: boolean;
  snapshot: LibraryView | null;
}

type Change = (file: FileMetadata) => FileMetadata;

/** One file's changes on their way to the server. */
interface Editing {
  /** The last record the server confirmed. */
  confirmed: FileMetadata;
  changes: Set<Change>;
  sending: Promise<unknown>;
}

const EVERYTHING = {
  q: "",
  tag: null,
  untagged: false,
  kind: null,
  visibility: null,
  archive: null,
} as const;

// Enough for every tag opened in a sitting without growing forever.
const MAX_ENTRIES = 60;
const PARALLEL = 6;
const LATE_MS = [5_000, 30_000];

function asPage(value: unknown): FilePage | null {
  return value !== null &&
    typeof value === "object" &&
    Array.isArray((value as FilePage).items)
    ? (value as FilePage)
    : null;
}

/** Lists run from the newest file to the oldest, like the server's. */
function comesAfter(a: FileMetadata, b: FileMetadata): boolean {
  return a.created_at === b.created_at
    ? a.id < b.id
    : a.created_at < b.created_at;
}

function inOrder(files: Iterable<FileMetadata>): FileMetadata[] {
  return [...files].sort((a, b) => (comesAfter(a, b) ? 1 : -1));
}

function newest(known: FileMetadata, answer: FileMetadata): FileMetadata {
  return answer.updated_at < known.updated_at ? known : { ...known, ...answer };
}

const unsavedStores = new Set<LibraryStore>();

/** Whether a change that is already on screen could still be lost. */
export function changesAreUnsaved(): boolean {
  return unsavedStores.size > 0;
}

function askToStay(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

/**
 * Every list the library has shown, kept in memory. Opening a tag or typing a
 * search answers from files already here, then the server's answer replaces it.
 */
export class LibraryStore {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private summaries = new Map<boolean, LibrarySummary>();
  private summaryRequest: AbortController | null = null;
  /** Whose files were counted last: only their own, or everyone's. */
  private counted = false;
  private readonly removed = new Set<string>();
  private readonly changed = new Map<
    string,
    { file: FileMetadata; turn: number }
  >();
  private turn = 0;
  private readonly editing = new Map<string, Editing>();
  private sending = 0;
  private readonly queue: Array<() => void> = [];
  private readonly unsaved = new Set<object>();
  private closed = false;

  constructor(
    private readonly cache: ResponseCache,
    readonly user: PublicUser,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private entry(query: LibraryQuery): Entry {
    const key = filesApiPath(query);
    let entry = this.entries.get(key);
    // Used last goes last, so the list on screen is never the one dropped.
    if (entry) this.entries.delete(key);
    else {
      const seeded = asPage(this.cache.get(key));
      entry = {
        query,
        items: seeded?.items ?? [],
        nextCursor: seeded?.next_cursor ?? null,
        top: seeded?.items[0],
        bottom: seeded?.items.at(-1),
        loadedAt: seeded ? this.cache.loadedAt(key) : 0,
        loadingMore: false,
        failed: false,
        request: null,
        again: false,
        snapshot: null,
      };
      // The answer sent with the page is only current the first time.
      this.cache.delete(key);
    }
    this.entries.set(key, entry);
    if (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    return entry;
  }

  /** Every list has the changes made here. The one used last also has the
   * latest news from the server, such as a finished thumbnail. */
  private newestFirst(): Entry[] {
    return [...this.entries.values()].reverse();
  }

  /** Files already loaded that match, for showing before the server answers. */
  private guess(query: LibraryQuery): FileMetadata[] {
    const matches = matcher(query, this.user.id);
    const seen = new Set<string>();
    const found: FileMetadata[] = [];
    for (const entry of this.newestFirst()) {
      if (entry.loadedAt === 0) continue;
      for (const file of entry.items) {
        if (seen.has(file.id)) continue;
        seen.add(file.id);
        if (matches(file)) found.push(file);
      }
    }
    return inOrder(found);
  }

  /** True when an unfiltered list is loaded to its end, so guesses are exact. */
  private hasEverything(mine: boolean): boolean {
    return [false, true].some((scope) => {
      if (scope && !mine) return false;
      const all = this.entries.get(
        filesApiPath({ ...EVERYTHING, mine: scope }),
      );
      return all !== undefined && all.loadedAt > 0 && all.nextCursor === null;
    });
  }

  view(query: LibraryQuery): LibraryView {
    const entry = this.entry(query);
    if (entry.snapshot) return entry.snapshot;
    const settled = entry.loadedAt > 0;
    entry.snapshot = {
      items: settled ? entry.items : this.guess(query),
      settled: settled || (!entry.failed && this.hasEverything(query.mine)),
      more: entry.nextCursor !== null,
      loadingMore: entry.loadingMore,
      failed: entry.failed,
    };
    return entry.snapshot;
  }

  private touch(entry?: Entry): void {
    if (entry) entry.snapshot = null;
    else for (const each of this.entries.values()) each.snapshot = null;
    this.emit();
  }

  /** Applies changes made after a request was sent, so a slow answer cannot
   * bring back a deleted file or an old tag. */
  private settle(items: FileMetadata[], query: LibraryQuery): FileMetadata[] {
    const matches = matcher(query, this.user.id);
    return items
      .filter((file) => !this.removed.has(file.id))
      .map((file) => {
        const editing = this.editing.get(file.id);
        if (editing) {
          editing.confirmed = newest(editing.confirmed, file);
          return this.withChanges(editing);
        }
        const local = this.changed.get(file.id)?.file;
        return local && local.updated_at > file.updated_at
          ? { ...file, ...local }
          : file;
      })
      .filter((file) => !this.changed.has(file.id) || matches(file));
  }

  /** Files stored or changed since a request was sent, which its answer may
   * not know about. */
  private since(turn: number, query: LibraryQuery): FileMetadata[] {
    const matches = matcher(query, this.user.id);
    return [...this.changed.values()].flatMap((change) =>
      change.turn > turn && matches(change.file) ? change.file : [],
    );
  }

  /**
   * Loads a list unless it was loaded in the last moment. A list that is
   * already open is asked for again as far as it was scrolled, or as far as
   * the given number of files and at least up to the ones already known.
   */
  async load(
    query: LibraryQuery,
    {
      maximumAgeMs = 5_000,
      through = Infinity,
    }: { maximumAgeMs?: number; through?: number } = {},
  ): Promise<void> {
    const entry = this.entry(query);
    if (entry.request) {
      if (maximumAgeMs === 0) entry.again = true;
      return;
    }
    if (entry.loadedAt > 0 && Date.now() - entry.loadedAt < maximumAgeMs)
      return;
    const request = new AbortController();
    entry.request = request;
    const asked = sessionNow();
    try {
      const { turn } = this;
      // As the server sent them. Changes go on top each time, since more can
      // be made while the next page is on its way.
      const answered = new Map<string, FileMetadata>();
      let cursor: string | null = null;
      let joined = false;
      do {
        const answer: FilePage = await apiFetch<FilePage>(
          filesApiPath(query, cursor),
          { signal: request.signal },
        );
        const last = answer.next_cursor ? answer.items.at(-1) : undefined;
        const isPast = (file: FileMetadata) =>
          last !== undefined && comesAfter(file, last);
        for (const file of answer.items) answered.set(file.id, file);
        const fresh = new Map<string, FileMetadata>();
        for (const file of this.settle([...answered.values()], query))
          fresh.set(file.id, file);
        for (const file of this.since(turn, query))
          if (!isPast(file) && !fresh.has(file.id)) fresh.set(file.id, file);
        // Pages further down stay until their own answer comes.
        const rest = entry.items.filter(
          (file) => isPast(file) && !fresh.has(file.id),
        );
        entry.items = [...inOrder(fresh.values()), ...rest];
        if (rest.length === 0) {
          entry.nextCursor = answer.next_cursor;
          entry.bottom = last;
        }
        entry.loadedAt = Date.now();
        entry.failed = false;
        this.touch(entry);
        joined ||= !entry.top || !isPast(entry.top);
        cursor =
          rest.length > 0 && (!joined || answered.size < through)
            ? answer.next_cursor
            : null;
      } while (cursor);
      [entry.top] = answered.values();
    } catch (error) {
      if (request.signal.aborted) return;
      // A list that is already on screen stays; focus or a retry asks again.
      if (entry.loadedAt === 0) entry.failed = true;
      if (isApiError(error) && error.status === 401) {
        if (asked === sessionNow()) return;
        // The session has been renewed since.
        entry.again = true;
      }
      this.touch(entry);
    } finally {
      if (entry.request === request) entry.request = null;
      const { again } = entry;
      entry.again = false;
      if (again && !request.signal.aborted)
        void this.load(query, { maximumAgeMs: 0 });
    }
  }

  async loadMore(query: LibraryQuery): Promise<void> {
    const entry = this.entry(query);
    if (!entry.nextCursor || entry.loadingMore) return;
    const cursor = entry.nextCursor;
    entry.loadingMore = true;
    this.touch(entry);
    try {
      const answer = await apiFetch<FilePage>(filesApiPath(query, cursor));
      if (entry.nextCursor !== cursor) return;
      const known = new Set(entry.items.map((file) => file.id));
      entry.items = [
        ...entry.items,
        ...this.settle(answer.items, query).filter(
          (file) => !known.has(file.id),
        ),
      ];
      entry.nextCursor = answer.next_cursor;
      entry.bottom = answer.items.at(-1);
    } catch {
      // The next scroll tries again.
    } finally {
      entry.loadingMore = false;
      this.touch(entry);
    }
  }

  summary(mine: boolean): LibrarySummary | null {
    const known = this.summaries.get(mine);
    if (known) return known;
    const seeded = this.cache.get<LibrarySummary>(tagsApiPath(mine));
    if (seeded) this.summaries.set(mine, seeded);
    return seeded ?? null;
  }

  async loadSummary(mine: boolean): Promise<void> {
    this.counted = mine;
    this.summaryRequest?.abort();
    const request = new AbortController();
    this.summaryRequest = request;
    try {
      const summary = await apiFetch<LibrarySummary>(tagsApiPath(mine), {
        signal: request.signal,
      });
      this.summaries.set(mine, summary);
      this.cache.set(tagsApiPath(mine), summary);
      this.emit();
    } catch {
      // The last known tags stay listed.
    }
  }

  find(id: string): FileMetadata | null {
    if (this.removed.has(id)) return null;
    for (const entry of this.newestFirst()) {
      const file = entry.items.find((candidate) => candidate.id === id);
      if (file) return file;
    }
    return (
      this.changed.get(id)?.file ??
      this.cache.get<FileMetadata>(`/api/files/${id}`) ??
      null
    );
  }

  isRemoved(id: string): boolean {
    return this.removed.has(id);
  }

  /** Waits for a turn, so a change to many files is a few requests at a time.
   * Nothing is sent any more once the person it was made by is gone. */
  async send<T>(task: () => Promise<T>): Promise<T> {
    const settled = this.unsettled();
    while (this.sending >= PARALLEL)
      await new Promise<void>((turn) => this.queue.push(turn));
    if (this.closed) return new Promise<never>(() => undefined);
    this.sending += 1;
    try {
      return await task();
    } finally {
      this.sending -= 1;
      this.queue.shift()?.();
      settled();
    }
  }

  /** Notes a change the server has not confirmed, until the function this
   * returns is called. Leaving the page before that can lose the change. */
  private unsettled(): () => void {
    const change = {};
    this.unsaved.add(change);
    unsavedStores.add(this);
    window.addEventListener("beforeunload", askToStay);
    return () => {
      this.unsaved.delete(change);
      if (this.unsaved.size === 0) this.nothingUnsaved();
    };
  }

  private nothingUnsaved(): void {
    this.unsaved.clear();
    unsavedStores.delete(this);
    if (unsavedStores.size === 0)
      window.removeEventListener("beforeunload", askToStay);
  }

  private withChanges({ confirmed, changes }: Editing): FileMetadata {
    return [...changes].reduce((file, change) => change(file), confirmed);
  }

  /**
   * Shows a change at once and sends it after the file's earlier ones, so the
   * server gets them in order. What it doesn't confirm goes away again.
   */
  async change<T>(
    file: FileMetadata,
    apply: Change,
    send: (confirm: (answer: FileMetadata) => void) => Promise<T>,
  ): Promise<T> {
    const editing: Editing = this.editing.get(file.id) ?? {
      confirmed: this.find(file.id) ?? file,
      changes: new Set(),
      sending: Promise.resolve(),
    };
    this.editing.set(file.id, editing);
    const change: Change = (each) => apply(each);
    const settled = this.unsettled();
    editing.changes.add(change);
    this.show(this.withChanges(editing));
    const sent = editing.sending.then(() =>
      this.send(() =>
        send((answer) => {
          editing.confirmed = newest(editing.confirmed, answer);
        }),
      ),
    );
    editing.sending = sent.catch(() => undefined);
    try {
      return await sent;
    } finally {
      settled();
      editing.changes.delete(change);
      // The file can have gone in the meantime.
      if (this.editing.get(file.id) === editing) {
        if (editing.changes.size === 0) this.editing.delete(file.id);
        this.show(this.withChanges(editing));
      }
    }
  }

  /** Takes in a new record, or one that changed. */
  put(file: FileMetadata): void {
    const editing = this.editing.get(file.id);
    if (editing) {
      editing.confirmed = newest(editing.confirmed, file);
      this.show(this.withChanges(editing));
      return;
    }
    // Answers can arrive out of order. The newest version stays on screen.
    const known = this.find(file.id);
    this.show(known ? newest(known, file) : file);
  }

  /** Asks for one file again. The list on screen may not have it, so a
   * refresh of that says nothing about it. */
  async recheck(id: string): Promise<void> {
    try {
      this.put(await apiFetch<FileMetadata>(`/api/files/${id}`));
    } catch (error) {
      if (isApiError(error) && error.status === 404) this.forget(id);
    }
  }

  /** For a change whose answer was lost. It may still be at work, so how it
   * ended can show later than the first look. */
  lookAgain(id: string): void {
    this.later(() => {
      void this.recheck(id);
      void this.loadSummary(this.counted);
    });
  }

  /** Looks now and later, for a file that may just have been stored. */
  lookForNew(query: () => LibraryQuery): void {
    const look = () => {
      void this.load(query(), { maximumAgeMs: 0 });
      void this.loadSummary(query().mine);
    };
    look();
    this.later(look);
  }

  private later(look: () => void): void {
    for (const wait of LATE_MS)
      setTimeout(() => {
        if (!this.closed) look();
      }, wait);
  }

  /** Shows a record everywhere it belongs. */
  private show(merged: FileMetadata): void {
    if (this.removed.has(merged.id)) return;
    this.turn += 1;
    this.changed.set(merged.id, { file: merged, turn: this.turn });
    for (const entry of this.entries.values()) {
      if (entry.loadedAt === 0) continue;
      const index = entry.items.findIndex((each) => each.id === merged.id);
      const belongs = matcher(entry.query, this.user.id)(merged);
      if (index !== -1) {
        entry.items = belongs
          ? entry.items.map((each) => (each.id === merged.id ? merged : each))
          : entry.items.filter((each) => each.id !== merged.id);
      } else if (belongs) {
        const at = entry.items.findIndex((each) => comesAfter(each, merged));
        if (at !== -1)
          entry.items = [
            ...entry.items.slice(0, at),
            merged,
            ...entry.items.slice(at),
          ];
        // One from further down comes with its own page.
        else if (
          entry.nextCursor === null ||
          (entry.bottom && !comesAfter(merged, entry.bottom))
        )
          entry.items = [...entry.items, merged];
      }
    }
    this.touch();
  }

  /** Takes a deleted file away for good. */
  remove(id: string): void {
    this.removed.add(id);
    this.forget(id);
  }

  /** Takes away a file the server no longer shows this person. It comes back
   * when the server lists it again. */
  forget(id: string): void {
    this.changed.delete(id);
    this.editing.delete(id);
    this.cache.delete(`/api/files/${id}`);
    for (const entry of this.entries.values())
      entry.items = entry.items.filter((file) => file.id !== id);
    this.touch();
  }

  open(): void {
    this.closed = false;
  }

  /** Stops what is on its way. The next person has a store of their own. */
  dispose(): void {
    this.closed = true;
    this.nothingUnsaved();
    for (const next of this.queue.splice(0)) next();
    for (const entry of this.entries.values()) entry.request?.abort();
    this.summaryRequest?.abort();
  }
}
