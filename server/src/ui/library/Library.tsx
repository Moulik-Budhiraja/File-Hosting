"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";

import { apiFetch, isApiError, onSessionReplaced } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { toBatches, type Batch, type Clock } from "@/lib/batches";
import {
  changeTag,
  comparisonLink,
  deleteFiles,
  setAccess,
  toMarkdown,
  transferTo,
} from "@/lib/file-actions";
import {
  ACCESS,
  ACCESS_ORDER,
  accessPhrase,
  awaitsThumbnail,
  copyPath,
  copySet,
  isAnimation,
  largePath,
  rawPath,
} from "@/lib/file-view";
import { measuresFor, setsIn, toPlan } from "@/lib/layout";
import {
  defaultMine,
  filesApiPath,
  isNarrowed,
  isPattern,
  kindOf,
  libraryHref,
  parseLibraryQuery,
  tagsApiPath,
  type LibraryQuery,
} from "@/lib/library-query";
import type { LibraryStore } from "@/lib/library-store";
import {
  cameByHistory,
  goUp,
  isOpenedAbove,
  navigate,
  splitHref,
  useHref,
} from "@/lib/location";
import { plainSpaces } from "@/lib/names";
import { useResponseCache } from "@/lib/response-cache";
import { safeStorageGet, safeStorageSet } from "@/lib/safe-storage";
import {
  besideEachOther,
  hasBoth,
  pairOf,
  placeOf,
  toSets,
  type FileSet,
} from "@/lib/sets";
import { projectsOf } from "@/lib/tag-names";
import type { FileMetadata, PublicUser, Visibility } from "@/lib/types";
import { UploadQueue } from "@/lib/uploads";
import { isPhone, useLook } from "@/lib/use-look";
import { NavLink } from "@/ui/ConsoleShell";
import { Icon } from "@/ui/icons";
import { anchorTo, Menu, MenuItem, type MenuAnchor } from "@/ui/Menu";
import { TopBar } from "@/ui/TopBar";

import { DeleteDialog } from "./DeleteDialog";
import { useClosedNames } from "./FileName";
import { FilterPanel, KIND_NAMES } from "./FilterPanel";
import { Grid, type GridHandle } from "./Grid";
import { useTileMotion, type Motion } from "./hover";
import { List } from "./List";
import { TagName } from "./TagName";
import { findTags, TagPicker } from "./TagPicker";
import { coversOf, TagCover, Tags } from "./Tags";
import { shownOf } from "./Tiles";
import { UploadSheet, UploadTray } from "./Uploads";
import { Viewer } from "./Viewer";
import { useReturnToScroll } from "./return-to-scroll";
import { pictureIn, shrink, type Ghost, type Origin } from "./zoom";

export type LibraryLayout = "grid" | "list";

/** The room there is for pictures. Starts from what the server laid out for. */
function useWidth(
  initial: number,
  onWidth: (width: number) => void,
): [(element: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(initial);
  const observer = useRef<ResizeObserver | null>(null);
  const report = useRef(onWidth);
  report.current = onWidth;
  const ref = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    if (!element || typeof ResizeObserver === "undefined") return;
    const take = (next: number) => {
      // Hidden behind another page it has no width. Keep the last one.
      if (next <= 0) return;
      setWidth(next);
      report.current(next);
    };
    take(element.clientWidth);
    observer.current = new ResizeObserver(([entry]) =>
      take(Math.round(entry!.contentRect.width)),
    );
    observer.current.observe(element);
  }, []);
  return [ref, width];
}

interface OpenMenu {
  anchor: MenuAnchor;
  ids: string[];
  /** The one file it was opened on, when that is one of several. */
  shown: string | null;
  page: "main" | "tags" | "access" | "owner";
}

interface LibraryProps {
  /** False while another page is showing. The library stays mounted. */
  active: boolean;
  place: "files" | "tags";
  store: LibraryStore;
  clock: Clock;
  layout: LibraryLayout;
  onLayout: (layout: LibraryLayout) => void;
  width: number;
  onWidth: (width: number) => void;
}

interface Toast {
  text: string;
  problem: boolean;
}

const COMPARE_KEY = "fs.compare";
const LONG_PRESS_MS = 420;
const MAX_FOUND_TAGS = 8;
/** The top bar and some room under it. */
const BAR = 88;

export function Library({
  active,
  place,
  store,
  clock,
  layout,
  onLayout,
  width: initialWidth,
  onWidth,
}: LibraryProps) {
  const { user, role, isAdmin } = useAuth();
  const cache = useResponseCache();
  const look = useLook();
  const href = useHref();
  const lastHref = useRef(href);
  if (active) lastHref.current = href;
  const { params, query, selected } = useMemo(() => {
    const parsed = splitHref(lastHref.current).params;
    return {
      params: parsed,
      query: parseLibraryQuery(parsed, role),
      selected: parsed.get("sel"),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [href, active, role]);

  const view = useSyncExternalStore(
    store.subscribe,
    () => store.view(query),
    () => store.view(query),
  );
  const summary = useSyncExternalStore(
    store.subscribe,
    () => store.summary(query.mine),
    () => store.summary(query.mine),
  );

  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [picking, setPicking] = useState(false);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [filterMenu, setFilterMenu] = useState<MenuAnchor | null>(null);
  const [searching, setSearching] = useState(query.q !== "");
  const [deleting, setDeleting] = useState<FileMetadata[] | null>(null);
  const deletingRef = useRef(deleting);
  deletingRef.current = deleting;
  const [choosing, setChoosing] = useState<File[] | null>(null);
  const [dragging, setDragging] = useState(false);
  // Two pictures of the same thing are there to be compared, so that is how
  // they open until someone says otherwise.
  const [compare, setCompare] = useState(true);
  const [info, setInfo] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  // What went wrong is not covered up by what went well.
  const say = useCallback(
    (text: string) =>
      setToast((current) =>
        current?.problem ? current : { text, problem: false },
      ),
    [],
  );
  const warn = useCallback(
    (text: string) => setToast({ text, problem: true }),
    [],
  );
  const [people, setPeople] = useState<PublicUser[]>(
    () => cache.get<{ users: PublicUser[] }>("/api/users")?.users ?? [],
  );
  const [fetched, setFetched] = useState<FileMetadata | null>(null);
  const [records, setRecords] = useState<ReadonlyMap<string, FileMetadata>>(
    new Map(),
  );
  const [attempt, setAttempt] = useState(0);
  const anchorId = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<GridHandle>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const chooserRef = useRef<HTMLInputElement>(null);
  const filterRef = useRef<HTMLButtonElement>(null);
  const [measure, width] = useWidth(initialWidth, onWidth);
  const body = useCallback(
    (element: HTMLDivElement | null) => {
      listRef.current = element;
      measure(element);
    },
    [measure],
  );

  useEffect(() => {
    if (safeStorageGet(COMPARE_KEY) === "0") setCompare(false);
  }, []);
  const changeCompare = useCallback((next: boolean) => {
    setCompare(next);
    safeStorageSet(COMPARE_KEY, next ? "1" : "0");
  }, []);

  const mine = query.mine;
  const queryRef = useRef(query);
  queryRef.current = query;
  const [queue] = useState(
    () =>
      new UploadQueue(
        (file) => {
          store.put(file);
          void store.loadSummary(queryRef.current.mine);
        },
        () => store.lookForNew(() => queryRef.current),
      ),
  );
  useEffect(() => {
    const stopListening = onSessionReplaced(() => queue.stop());
    return () => {
      stopListening();
      queue.dispose();
    };
  }, [queue]);

  const go = useCallback(
    (
      next: LibraryQuery,
      {
        open = null,
        replace = false,
        above = open !== null,
      }: { open?: string | null; replace?: boolean; above?: boolean } = {},
    ) =>
      navigate(libraryHref(next, role, open, params), {
        replace,
        above,
        overPage: open !== null,
      }),
    [role, params],
  );

  /* ---- loading ---- */

  const typing = useRef(false);
  useEffect(() => {
    if (!active) return;
    const load = () => {
      typing.current = false;
      void store.load(query);
    };
    if (!typing.current) {
      load();
      return;
    }
    // Loaded files already answer each keystroke. The server gets the word.
    const timer = setTimeout(load, 120);
    return () => clearTimeout(timer);
  }, [active, store, query]);

  useEffect(() => {
    if (active && !cache.isFresh(tagsApiPath(mine)))
      void store.loadSummary(mine);
  }, [active, cache, store, mine]);

  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      // Both events can come at once, and one look is enough for them.
      void store.load(query, { maximumAgeMs: 500 });
      void store.loadSummary(query.mine);
      if (selected) void store.recheck(selected);
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, store, query, selected]);

  // Pictures for new uploads are made in the background within seconds.
  const waiting = view.items.reduce(
    (last, each, position) =>
      awaitsThumbnail(each, Date.now()) ? position + 1 : last,
    0,
  );
  useEffect(() => {
    if (!active || waiting === 0) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible")
        void store.load(query, { maximumAgeMs: 1_000, through: waiting });
    }, 2_500);
    return () => clearInterval(timer);
  }, [active, waiting, store, query]);

  useEffect(() => {
    if (!isAdmin || people.length > 0) return;
    const request = new AbortController();
    apiFetch<{ users: PublicUser[] }>("/api/users", { signal: request.signal })
      .then(({ users }) => {
        cache.set("/api/users", { users });
        setPeople(users);
      })
      .catch(() => undefined);
    return () => request.abort();
  }, [isAdmin, people.length, cache]);

  /* ---- what is on screen ---- */

  const inTags = place === "tags";
  const inList = layout === "list";
  const byTag = !query.tag && !query.untagged;
  const batches = useMemo(
    () => toBatches(view.items, clock, { byTag }),
    [view.items, clock, byTag],
  );
  // Names the list on screen, whichever file is open over it.
  const list = filesApiPath(query);
  const shelf = filesApiPath({ ...query, q: "" });
  const needle =
    query.q.trim() && !isPattern(query.q)
      ? plainSpaces(query.q.trim()).toLocaleLowerCase("en-US")
      : "";
  // A search shows the names it matched, and everything that has them. The
  // full library shows the newest of a large batch, so it can't bury the rest.
  const captions = query.q.trim() !== "";
  const plan = useMemo(
    () =>
      toPlan(batches, {
        width,
        captions,
        opened: byTag && !captions ? opened : null,
        lead: byTag && !captions && !isNarrowed(query, role),
      }),
    [batches, width, captions, byTag, opened, query, role],
  );
  const measures = useMemo(
    () => measuresFor(width, captions),
    [width, captions],
  );
  const setOf = useMemo(() => {
    const found = new Map<string, FileSet>();
    for (const batch of batches)
      for (const set of batch.sets)
        for (const file of set.files) found.set(file.id, set);
    return found;
  }, [batches]);
  /** What is chosen and moved through as one: a tile, or a line of the list. */
  const units = useMemo(
    () =>
      inList
        ? view.items.map((file) => [file])
        : setsIn(plan).map((set) => set.files),
    [inList, view.items, plan],
  );
  // The viewer walks through every file, also those a batch has folded away.
  const ordered = useMemo(
    () => batches.flatMap((batch) => batch.sets),
    [batches],
  );
  const tags = useMemo(() => summary?.tags ?? [], [summary]);
  const projects = useMemo(() => projectsOf(tags), [tags]);
  useClosedNames(listRef, inList || captions ? units : null);

  useEffect(() => {
    setPicked(new Set());
    setPicking(false);
    setMenu(null);
    anchorId.current = null;
    // A search keeps them, so files can be gathered from several.
  }, [shelf]);

  // Another list starts at its top. After Back the browser returns to where
  // the reader was.
  const shownList = useRef(list);
  useLayoutEffect(() => {
    if (!active || shownList.current === list) return;
    shownList.current = list;
    if (!cameByHistory()) window.scrollTo(0, 0);
  }, [active, list]);

  const placeOfFile = useCallback(
    (id: string) =>
      gridRef.current?.find(inList ? id : (setOf.get(id)?.key ?? id)) ?? null,
    [inList, setOf],
  );
  /** Scrolls to a file that is not in view. It may not even be drawn yet. */
  const reveal = useCallback(
    (id: string, above = 0) => {
      const place = placeOfFile(id);
      const column = listRef.current;
      if (!place || !column) return;
      const top = column.getBoundingClientRect().top + place.top;
      if (
        top < BAR + above ||
        top + Math.min(place.height, 240) > window.innerHeight
      )
        window.scrollBy(0, top - BAR - above);
    },
    [placeOfFile],
  );

  // What is on the screen stays there while other things change above it: files
  // that arrive, a new width, the list instead of the grid. It is told by the
  // places in the last drawing, as this one is there already.
  const drawn = useRef<{ list: string; places: GridHandle } | null>(null);
  const foldedTo = useRef<string | null>(null);
  useLayoutEffect(() => {
    const last = drawn.current;
    const places = gridRef.current;
    drawn.current = places && { list, places };
    const folded = foldedTo.current;
    foldedTo.current = null;
    if (!active || !last || !places || last.places === places) return;
    if (last.list !== list) return;
    if (folded) return reveal(folded, measures.head);
    const height = -listRef.current!.getBoundingClientRect().top;
    if (height <= 0) return;
    for (const { id, top } of last.places.filesFrom(height + BAR)) {
      const place = placeOfFile(id);
      if (!place) continue;
      if (Math.abs(place.top - top) >= 1) window.scrollBy(0, place.top - top);
      return;
    }
  });

  useReturnToScroll(active, `${place} ${list}`, view.settled && !view.more);

  // Going to another page with Back must not leave these on top of it.
  useEffect(() => {
    if (active) return;
    setMenu(null);
    setFilterMenu(null);
    setDeleting(null);
    setChoosing(null);
    setDragging(false);
  }, [active]);

  // Files deleted here or elsewhere stop counting as chosen.
  useEffect(() => {
    setPicked((current) => {
      const left = [...current].filter((id) => store.find(id));
      return left.length === current.size ? current : new Set(left);
    });
  }, [store, view.items]);

  /* ---- more files as the end comes near ---- */

  const more = view.more;
  const sentinel = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || typeof IntersectionObserver === "undefined") return;
      let again: ReturnType<typeof setInterval> | undefined;
      const observer = new IntersectionObserver(
        ([entry]) => {
          clearInterval(again);
          if (!entry!.isIntersecting) return;
          void store.loadMore(query);
          // While the end stays in view nothing else would ask again after a
          // page that failed, or that a refresh was in the way of.
          again = setInterval(() => void store.loadMore(query), 3_000);
        },
        { rootMargin: "1200px" },
      );
      observer.observe(element);
      return () => {
        observer.disconnect();
        clearInterval(again);
      };
    },
    // A new page of files moves the end, so look again after each one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, query, view.items.length],
  );

  /* ---- the open file ---- */

  const listed = selected ? store.find(selected) : null;
  const file =
    listed ??
    (selected && fetched?.id === selected && !store.isRemoved(selected)
      ? fetched
      : null);
  useEffect(() => {
    if (!active || !selected || listed) return;
    const request = new AbortController();
    apiFetch<FileMetadata>(`/api/files/${encodeURIComponent(selected)}`, {
      signal: request.signal,
    })
      .then(setFetched)
      .catch((error: unknown) => {
        if (request.signal.aborted) return;
        if (isApiError(error) && error.status < 500) {
          // Deleted, or not theirs to see: show the library without it.
          go(query, { replace: true });
          return;
        }
        warn("Couldn't open the file. Trying again.");
        retry = setTimeout(() => setAttempt((count) => count + 1), 3_000);
      });
    let retry: ReturnType<typeof setTimeout> | undefined;
    return () => {
      request.abort();
      clearTimeout(retry);
    };
  }, [active, selected, listed, attempt, go, query, warn]);

  // What only a single file's record says: its fingerprint, and the size of
  // the original picture.
  const record = file ? (records.get(file.id) ?? file) : null;
  const openSet = useMemo(
    () => (file ? (setOf.get(file.id) ?? toSets([file])[0]!) : null),
    [file, setOf],
  );
  const lacking =
    [
      ...(file ? [file] : []),
      ...(openSet ? besideEachOther(openSet) : []),
    ].find(
      (each) =>
        !records.has(each.id) &&
        (!each.sha256 ||
          (kindOf(each.mime_type) === "image" && !each.dimensions)),
    )?.id ?? null;
  useEffect(() => {
    if (!lacking) return;
    const request = new AbortController();
    apiFetch<FileMetadata>(`/api/files/${lacking}`, { signal: request.signal })
      .then((answer) =>
        setRecords((current) => new Map(current).set(lacking, answer)),
      )
      .catch(() => undefined);
    return () => request.abort();
  }, [lacking]);

  // Taking the tag off that the list is about takes the file out of the list.
  // The ones beside it stay its neighbours until another one is opened.
  const at = openSet ? ordered.indexOf(openSet) : -1;
  const seenAt = useRef<{ sets: FileSet[]; at: number } | null>(null);
  if (at !== -1) seenAt.current = { sets: ordered, at };
  else if (!file) seenAt.current = null;
  const around = useMemo(() => {
    const last = seenAt.current;
    if (!openSet || !last) return { previous: null, next: null, strip: [] };
    const now = (set: FileSet) =>
      set === last.sets[last.at]
        ? openSet
        : set.files.map(({ id }) => setOf.get(id)).find(Boolean);
    const beside = (sets: FileSet[]) => sets.map(now).find(Boolean) ?? null;
    const batch = batches.find(({ sets }) => sets.includes(openSet));
    const next = beside(last.sets.slice(last.at + 1));
    return {
      previous: beside(last.sets.slice(0, last.at).reverse()),
      next,
      strip:
        batch?.sets ??
        batches.find(({ sets }) => next && sets.includes(next))?.sets ??
        [],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- at stands for it
  }, [openSet, at, batches, setOf]);
  const { previous, next, strip } = around;
  const nearEnd = at !== -1 && at > ordered.length - 6;
  useEffect(() => {
    if (nearEnd && more) void store.loadMore(query);
    // Each step along the last files asks again, in case a page failed.
  }, [at, nearEnd, more, store, query]);

  const elementOf = useCallback(
    (id: string | null) =>
      id
        ? (listRef.current?.querySelector<HTMLElement>(`[data-id="${id}"]`) ??
          listRef.current?.querySelector<HTMLElement>(
            `[data-set="${setOf.get(id)?.key ?? ""}"]`,
          ) ??
          null)
        : null,
    [setOf],
  );
  const from = useRef<Origin | null>(null);
  const open = useCallback(
    (id: string) => {
      if (!selected) {
        from.current = pictureIn(elementOf(id));
        // On a phone the details cover the picture that was asked for.
        if (isPhone()) setInfo(false);
      }
      go(query, { open: id, replace: selected !== null });
    },
    [go, query, selected, elementOf],
  );
  /** Keeps the keyboard's place when what it was on has gone away. */
  const focusFile = useCallback(
    (id: string | null) => {
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now.isConnected) return;
        const element =
          elementOf(id) ??
          listRef.current?.querySelector<HTMLElement>("[data-id]");
        element?.querySelector("a")?.focus({ preventScroll: true });
      });
    },
    [elementOf],
  );
  const close = useCallback(
    () => goUp(libraryHref(query, role, null, params)),
    [query, role, params],
  );
  const lastOpen = useRef<string | null>(null);
  const ghost = useRef<Ghost | null>(null);
  const keepGhost = useCallback((last: Ghost | null) => {
    ghost.current = last;
  }, []);
  useLayoutEffect(() => {
    // However it was closed, the Back button included.
    const left = lastOpen.current;
    if (active && !selected && left) {
      // What was open on top of it goes with it.
      setMenu(null);
      setDeleting(null);
      reveal(left);
      if (ghost.current) shrink(ghost.current, elementOf(left));
      focusFile(left);
    }
    if (!selected) ghost.current = from.current = null;
    lastOpen.current = active ? selected : null;
  }, [active, selected, focusFile, reveal, elementOf]);

  const heading = file?.name ?? query.tag ?? (inTags ? "Tags" : "Files");
  useEffect(() => {
    if (active) document.title = heading;
  }, [active, heading]);

  /* ---- actions ---- */

  useEffect(() => {
    if (!toast) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Time spent in another tab doesn't count, since nobody saw it there.
    const count = () => {
      clearTimeout(timer);
      if (document.visibilityState !== "hidden")
        timer = setTimeout(() => setToast(null), toast.problem ? 5_000 : 3_500);
    };
    count();
    document.addEventListener("visibilitychange", count);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", count);
    };
  }, [toast]);

  const canManage = useCallback(
    (each: FileMetadata) => isAdmin || each.owner_id === user.id,
    [isAdmin, user.id],
  );
  const filesFor = useCallback(
    (ids: Iterable<string>) =>
      [...ids].flatMap((id) => store.find(id) ?? (file?.id === id ? file : [])),
    [store, file],
  );

  const copyText = useCallback(
    async (text: string, done: string | null, failed: string) => {
      try {
        await navigator.clipboard.writeText(text);
        if (done) say(done);
        return true;
      } catch {
        warn(failed);
        return false;
      }
    },
    [say, warn],
  );
  const copyLinks = useCallback(
    async (
      files: FileMetadata[],
      { direct = false, quiet = false } = {},
    ): Promise<boolean> => {
      if (files.length === 0) return false;
      const links = files.map((each) =>
        direct ? `${each.raw_url}` : each.preview_url,
      );
      const one = files.length === 1;
      return copyText(
        links.join("\n"),
        quiet ? null : one ? "Link copied" : `${files.length} links copied`,
        one
          ? `Couldn't copy. The link is ${links[0]}`
          : "Couldn't copy the links",
      );
    },
    [copyText],
  );
  const copyComparison = useCallback(
    (pair: { before: FileMetadata; after: FileMetadata }, quiet = false) => {
      const link = comparisonLink(pair);
      return copyText(
        link,
        quiet ? null : "Link copied",
        `Couldn't copy. The link is ${link}`,
      );
    },
    [copyText],
  );

  const report = useCallback(
    (work: Promise<string | null>) => {
      void work.then((problem) => {
        if (problem) warn(problem);
        void store.loadSummary(query.mine);
      });
    },
    [store, query.mine, warn],
  );
  const applyAccess = useCallback(
    (files: FileMetadata[], visibility: Visibility) =>
      report(setAccess(store, files.filter(canManage), visibility)),
    [report, store, canManage],
  );
  const applyTag = useCallback(
    (files: FileMetadata[], operation: "add" | "remove", tag: string) =>
      report(changeTag(store, files.filter(canManage), operation, tag)),
    [report, store, canManage],
  );

  const download = (files: FileMetadata[]) => {
    for (const each of files) {
      const link = document.createElement("a");
      link.href = rawPath(each);
      link.download = each.name;
      document.body.append(link);
      link.click();
      link.remove();
    }
  };

  /** The files a tile or a line stands for. */
  const unitOf = useCallback(
    (id: string): string[] =>
      inList ? [id] : (setOf.get(id)?.files.map((each) => each.id) ?? [id]),
    [inList, setOf],
  );
  const toggle = useCallback(
    (id: string) => {
      anchorId.current = id;
      const ids = unitOf(id);
      setPicked((current) => {
        const updated = new Set(current);
        const all = ids.every((each) => updated.has(each));
        for (const each of ids) {
          if (all) updated.delete(each);
          else updated.add(each);
        }
        return updated;
      });
    },
    [unitOf],
  );
  const clearPicked = useCallback(() => {
    setPicked(new Set());
    setPicking(false);
    focusFile(anchorId.current);
  }, [focusFile]);
  const pickThrough = (id: string) => {
    const positionOf = (wanted: string | null) =>
      units.findIndex((files) => files.some((each) => each.id === wanted));
    const from = positionOf(anchorId.current);
    const to = positionOf(id);
    if (from === -1 || to === -1) return toggle(id);
    const [start, end] = from < to ? [from, to] : [to, from];
    setPicked(
      new Set([
        ...picked,
        ...units
          .slice(start, end + 1)
          .flatMap((files) => files.map((each) => each.id)),
      ]),
    );
  };

  const openTag = useCallback(
    (batch: Batch) => {
      const [tag = null] = batch.files[0]!.tags;
      go({ ...query, q: "", tag, untagged: tag === null });
    },
    [go, query],
  );

  const idAt = (target: EventTarget): string | null =>
    (target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id ??
    null;
  /** A finger that stayed on a tile has chosen it, and lifts off as a click. */
  const heldDown = useRef(false);

  const onListClick = (event: React.MouseEvent) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-action]",
    );
    const action = target?.dataset.action;
    if (heldDown.current) {
      heldDown.current = false;
      event.preventDefault();
      return;
    }
    const plain =
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey;
    const batch = target?.dataset.batch
      ? batches.find((each) => each.key === target.dataset.batch)
      : undefined;
    if (batch) {
      if (action === "copy-batch") void copyLinks(batch.files);
      else if (action === "fold") {
        const updated = new Set(opened);
        updated.delete(batch.key);
        foldedTo.current = batch.files[0]!.id;
        setOpened(updated);
        focusFile(batch.files[0]!.id);
      } else if (plain) {
        event.preventDefault();
        openTag(batch);
      }
      return;
    }
    const id = idAt(event.target);
    if (!id) return;
    if (action === "more") {
      event.preventDefault();
      const key = batches.find((each) =>
        each.files.some((file) => file.id === id),
      )?.key;
      if (key) setOpened(new Set([...opened, key]));
      focusFile(id);
      return;
    }
    if (action === "copy") {
      void copyLinks(filesFor([id]));
      return;
    }
    if (event.shiftKey && (picked.size > 0 || action === "pick")) {
      event.preventDefault();
      pickThrough(id);
      return;
    }
    if (
      action === "pick" ||
      picking ||
      picked.size > 0 ||
      event.metaKey ||
      event.ctrlKey
    ) {
      event.preventDefault();
      toggle(id);
      return;
    }
    if (event.button !== 0 || event.altKey) return;
    event.preventDefault();
    open(id);
  };

  const openMenu = (id: string, anchor: MenuAnchor) =>
    setMenu(
      picked.has(id)
        ? { anchor, ids: [...picked], shown: null, page: "main" }
        : { anchor, ids: unitOf(id), shown: id, page: "main" },
    );
  const openMenuRef = useRef(openMenu);
  openMenuRef.current = openMenu;

  const byTouch = useRef(false);
  const holding = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const letGo = useCallback(() => clearTimeout(holding.current), []);
  const press = useRef({ x: 0, y: 0 });
  const onListPointerDown = (event: React.PointerEvent) => {
    byTouch.current = event.pointerType === "touch";
    heldDown.current = false;
    letGo();
    const id = idAt(event.target);
    if (!byTouch.current || !id) return;
    press.current = { x: event.clientX, y: event.clientY };
    holding.current = setTimeout(() => {
      heldDown.current = true;
      toggle(id);
    }, LONG_PRESS_MS);
  };
  const onListPointerMove = (event: React.PointerEvent) => {
    if (
      Math.hypot(
        event.clientX - press.current.x,
        event.clientY - press.current.y,
      ) > 8
    )
      letGo();
  };

  const onListContextMenu = (event: React.MouseEvent) => {
    const id = idAt(event.target);
    if (!id) return;
    event.preventDefault();
    // Holding a finger down chooses, and must not also open this.
    if (byTouch.current) return;
    // A keyboard opens it with no pointer position to go by.
    const element = event.target as HTMLElement;
    openMenu(
      id,
      event.clientX === 0 && event.clientY === 0
        ? anchorTo(element.closest("[data-id]")!)
        : { kind: "point", x: event.clientX, y: event.clientY },
    );
  };

  const onListDragStart = (event: React.DragEvent) => {
    const id = idAt(event.target);
    const [each] = id ? filesFor([id]) : [];
    if (!each) return;
    event.dataTransfer.effectAllowed = "copyLink";
    event.dataTransfer.setData("text/uri-list", each.preview_url);
    event.dataTransfer.setData("text/plain", each.preview_url);
    event.dataTransfer.setData(
      "DownloadURL",
      `${each.mime_type}:${each.name}:${each.raw_url}`,
    );
  };

  const covered =
    menu !== null ||
    filterMenu !== null ||
    deleting !== null ||
    choosing !== null;

  const motionOf = useCallback(
    (key: string): Motion | null => {
      const set = ordered.find((each) => each.key === key);
      if (!set) return null;
      const shown = shownOf(set, look, needle);
      const pair = pairOf(set, placeOf(set, shown.id).look);
      if (pair?.after === shown)
        return {
          kind: "wipe",
          source: copyPath(pair.before, "small"),
          sizes: copySet(pair.before),
          even: pair.even,
        };
      if (kindOf(shown.mime_type) === "video")
        return { kind: "video", source: rawPath(shown) };
      return isAnimation(shown)
        ? { kind: "animation", source: rawPath(shown) }
        : null;
    },
    [ordered, look, needle],
  );
  /** Loads what opening this would show, so that it is there at once. */
  const loadEarly = useCallback(
    (key: string) => {
      const set = ordered.find((each) => each.key === key);
      if (!set) return;
      const shown = shownOf(set, look, needle);
      const pair = pairOf(set, placeOf(set, shown.id).look);
      for (const each of pair ? [pair.after, pair.before] : [shown]) {
        const source = largePath(each);
        if (source) new Image().src = source;
      }
    },
    [ordered, look, needle],
  );
  useTileMotion(
    listRef,
    active && !inTags && !inList && !selected && !covered,
    motionOf,
    loadEarly,
  );

  useEffect(() => {
    if (!active || covered || selected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const command = event.metaKey || event.ctrlKey;
      if (event.key === "/" && !target.closest("input, textarea")) {
        event.preventDefault();
        setSearching(true);
        searchRef.current?.focus();
        return;
      }
      if (
        inTags ||
        target.closest("input, textarea, select, .menu, [role=dialog]")
      )
        return;
      const focused = target.closest<HTMLElement>("[data-id]");
      const id = focused?.dataset.id ?? null;
      const chosen = picked.size > 0 ? [...picked] : id ? [id] : [];
      if (event.key === "Escape" && (picked.size > 0 || picking)) {
        event.preventDefault();
        clearPicked();
      } else if (command && event.key === "a") {
        event.preventDefault();
        setPicked(
          new Set(units.flatMap((files) => files.map((each) => each.id))),
        );
      } else if (
        command &&
        event.key === "c" &&
        chosen.length > 0 &&
        !window.getSelection()?.toString()
      ) {
        event.preventDefault();
        void copyLinks(filesFor(chosen));
      } else if (command || event.altKey) {
        return;
      } else if (event.key === " " && id && !target.closest("button")) {
        event.preventDefault();
        const rest = focused!.querySelector<HTMLElement>(
          '[data-action="more"]',
        );
        if (rest) rest.click();
        else if (event.shiftKey || picked.size > 0) toggle(id);
        else open(id);
      } else if (event.key === "x" && id) {
        toggle(id);
      } else if (event.key === "m" && id) {
        // Macs have no key that opens a right-click menu.
        openMenuRef.current(id, anchorTo(focused!));
      } else if (
        (event.key === "Delete" || event.key === "Backspace") &&
        chosen.length > 0
      ) {
        const files = filesFor(
          picked.size > 0 ? chosen : chosen.flatMap(unitOf),
        ).filter(canManage);
        if (files.length > 0) {
          event.preventDefault();
          setDeleting(files);
        }
      } else if (event.key.startsWith("Arrow")) {
        const links = Array.from(
          listRef.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [],
        );
        if (links.length === 0) return;
        const current = focused ? links.indexOf(focused) : -1;
        const target =
          current === -1 ? links[0] : neighbour(links, current, event.key);
        if (!target) return;
        event.preventDefault();
        target.querySelector("a")?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    active,
    inTags,
    covered,
    selected,
    picked,
    picking,
    units,
    unitOf,
    canManage,
    clearPicked,
    copyLinks,
    filesFor,
    open,
    toggle,
  ]);

  /* ---- dropping files anywhere ---- */

  useEffect(() => {
    if (!active) return;
    let depth = 0;
    let last: Node | null = null;
    const carriesFiles = (event: DragEvent) =>
      event.dataTransfer?.types.includes("Files") ?? false;
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      // A picture that was replaced under the pointer is never left.
      if (last && !last.isConnected) depth -= 1;
      last = event.target as Node;
      depth += 1;
      setDragging(!deleting);
    };
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth -= 1;
      if (depth <= 0) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      if (deleting) return;
      const dropped = Array.from(event.dataTransfer?.items ?? []).filter(
        (item) => item.kind === "file",
      );
      // A folder also comes as a file, but one that can't be read.
      const files = dropped.flatMap((item) =>
        item.webkitGetAsEntry()?.isDirectory ? [] : (item.getAsFile() ?? []),
      );
      if (files.length < dropped.length)
        warn("Folders can't be uploaded. Drop the files inside instead.");
      // More can be dropped while the first ones are being named.
      if (files.length > 0)
        setChoosing((current) => [...(current ?? []), ...files]);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [active, deleting, warn]);

  /* ---- drawing ---- */

  // A search is one step, so Back leads to what was there before it.
  const search = (text: string) => {
    typing.current = true;
    const starts = query.q === "" && !(isOpenedAbove() && !inTags);
    go({ ...query, q: text }, { replace: !starts, above: true });
  };
  const endSearch = () => goUp(libraryHref({ ...query, q: "" }, role));
  const cleared: LibraryQuery = {
    ...query,
    q: "",
    kind: null,
    visibility: null,
    archive: null,
    mine: defaultMine(role),
  };
  const filters: Array<{ label: string; without: LibraryQuery }> = [];
  if (query.kind)
    filters.push({
      label: KIND_NAMES[query.kind],
      without: { ...query, kind: null },
    });
  if (query.visibility)
    filters.push({
      label: ACCESS[query.visibility].short,
      without: { ...query, visibility: null },
    });
  if (query.mine !== defaultMine(role))
    filters.push({
      label: query.mine ? "Yours" : "Everyone’s",
      without: { ...query, mine: defaultMine(role) },
    });
  if (query.archive)
    filters.push({
      label: query.archive === "none" ? "Not folders" : "Folders",
      without: { ...query, archive: null },
    });
  const pickedFiles = filesFor(picked);
  const menuFiles = menu ? filesFor(menu.ids) : [];
  const menuManaged = menuFiles.filter(canManage);
  const count = menuFiles.length;
  const [menuShown = null] = menu?.shown ? filesFor([menu.shown]) : [];
  const menuOne = menuShown ?? (count === 1 ? menuFiles[0]! : null);
  const menuSet =
    menuShown && count > 1 ? (setOf.get(menuShown.id) ?? null) : null;
  const menuPair =
    menuSet && menuShown
      ? pairOf(menuSet, placeOf(menuSet, menuShown.id).look)
      : null;
  const comparing = file !== null && compare && menuPair !== null;
  // Its files can go while it is open. Unseen, it would hold every shortcut.
  if (menu && count === 0) setMenu(null);
  const ownerName = (each: FileMetadata): string | null => {
    if (!each.owner_id) return null;
    if (each.owner_id === user.id) return user.username;
    return (
      people.find((person) => person.id === each.owner_id)?.username ??
      (isAdmin ? null : "another user")
    );
  };
  const hrefOf = useCallback(
    (id: string) => libraryHref(query, role, id),
    [query, role],
  );
  const tagHrefOf = useCallback(
    (batch: Batch) => {
      const { tags: names } = batch.files[0]!;
      return names.length > 1
        ? null
        : libraryHref(
            {
              ...query,
              q: "",
              tag: names[0] ?? null,
              untagged: names.length === 0,
            },
            role,
          );
    },
    [query, role],
  );
  const foundTags = useMemo(
    () =>
      needle && byTag ? findTags(tags, needle).slice(0, MAX_FOUND_TAGS) : [],
    [needle, byTag, tags],
  );
  const everything = useSyncExternalStore(
    store.subscribe,
    () => store.view({ ...cleared, tag: null, untagged: false, mine }).items,
    () => store.view({ ...cleared, tag: null, untagged: false, mine }).items,
  );
  const foundCovers = useMemo(
    () => (foundTags.length > 1 ? coversOf(everything) : null),
    [foundTags.length, everything],
  );
  const plural = (many: number) => `${many} ${many === 1 ? "file" : "files"}`;

  // Read out as a search or a filter changes what shows.
  const spoken = inTags
    ? ""
    : view.items.length === 0
      ? view.settled || view.failed
        ? ""
        : "Loading…"
      : view.settled && !view.more && (captions || filters.length > 0)
        ? `${plural(view.items.length)} found`
        : "";
  const failure = (
    <div className="state" role="alert">
      <h2>Couldn&apos;t load files</h2>
      <button
        type="button"
        className="button"
        onClick={() => void store.load(query)}
      >
        Retry
      </button>
    </div>
  );
  const run = (action: () => void) => () => {
    action();
    setMenu(null);
  };
  const copyPair = menuPair ? (
    <MenuItem
      hint={comparing ? "⌘C" : undefined}
      onSelect={run(() => void copyComparison(menuPair))}
    >
      Copy comparison link
    </MenuItem>
  ) : null;

  return (
    <>
      <div
        className="library-page"
        hidden={!active}
        inert={active && file !== null}
      >
        <TopBar
          place={place}
          search={
            <div
              className="search library-search"
              data-open={searching || query.q !== "" || undefined}
            >
              <Icon name="search" size={18} />
              <input
                ref={searchRef}
                className="input"
                type="search"
                placeholder={query.tag ? `Search ${query.tag}` : "Search"}
                aria-label="Search names and tags"
                value={query.q}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="search"
                onChange={(event) => search(event.target.value)}
                onBlur={() => setSearching(false)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    if (query.q) endSearch();
                    else {
                      event.currentTarget.blur();
                      focusFile(null);
                    }
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    listRef.current
                      ?.querySelector<HTMLElement>("[data-id] a")
                      ?.focus();
                  }
                }}
              />
              {query.q || searching ? (
                <button
                  type="button"
                  className="search-clear"
                  data-empty={query.q === "" || undefined}
                  aria-label={query.q ? "Clear search" : "Close search"}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    if (!query.q) {
                      searchRef.current?.blur();
                      return;
                    }
                    endSearch();
                    searchRef.current?.focus();
                  }}
                >
                  <Icon name="close" size={18} />
                </button>
              ) : null}
            </div>
          }
        >
          <button
            type="button"
            className="icon-button phone-only"
            aria-label="Search"
            onClick={() => {
              // An iPhone shows its keyboard only for a field that gets the
              // focus in the tap itself.
              flushSync(() => setSearching(true));
              searchRef.current?.focus();
            }}
          >
            <Icon name="search" />
          </button>
          {inTags ? null : (
            <button
              ref={filterRef}
              type="button"
              className="icon-button filter-button"
              aria-label="View and filter"
              title="View and filter"
              aria-haspopup="dialog"
              aria-expanded={filterMenu !== null}
              onClick={(event) =>
                setFilterMenu(anchorTo(event.currentTarget, "end"))
              }
            >
              <Icon name="filter" />
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label="Upload"
            title="Upload"
            onClick={() => chooserRef.current?.click()}
          >
            <Icon name="plus" />
          </button>
          <input
            ref={chooserRef}
            type="file"
            multiple
            hidden
            aria-label="Choose files to upload"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              if (files.length > 0) setChoosing(files);
            }}
          />
        </TopBar>
        <main className="library">
          <p className="visually-hidden" role="status">
            {spoken}
          </p>
          {query.tag || query.untagged || filters.length > 0 ? (
            <div className="library-head">
              {query.tag || query.untagged ? (
                <h1 title={query.tag ?? undefined}>
                  {query.tag ? (
                    <TagName name={query.tag} projects={projects} whole />
                  ) : (
                    "Untagged"
                  )}
                </h1>
              ) : (
                <h1 className="visually-hidden">Files</h1>
              )}
              {view.settled && !view.more ? (
                <span className="library-count" aria-hidden="true">
                  {plural(view.items.length)}
                </span>
              ) : null}
              {filters.map(({ label, without }) => (
                <button
                  key={label}
                  type="button"
                  className="filter-on"
                  aria-label={`Remove filter ${label}`}
                  onClick={() => {
                    go(without);
                    filterRef.current?.focus();
                  }}
                >
                  {label}
                  <Icon name="close" size={14} />
                </button>
              ))}
            </div>
          ) : (
            <h1 className="visually-hidden">{inTags ? "Tags" : "Files"}</h1>
          )}
          {foundCovers ? (
            <ul className="found-tags" aria-label="Tags">
              {foundTags.map(({ name }) => (
                <li key={name}>
                  <NavLink
                    href={libraryHref(
                      { ...query, q: "", tag: name, untagged: false },
                      role,
                    )}
                  >
                    <TagCover sets={foundCovers.get(name) ?? []} width={76} />
                    <TagName name={name} projects={projects} needle={needle} />
                  </NavLink>
                </li>
              ))}
            </ul>
          ) : null}
          <div
            ref={body}
            className="library-body"
            data-picking={picking || picked.size > 0 || undefined}
            onClick={onListClick}
            onContextMenu={onListContextMenu}
            onDragStart={onListDragStart}
            onPointerDown={onListPointerDown}
            onPointerMove={onListPointerMove}
            onPointerUp={letGo}
            onPointerCancel={letGo}
          >
            {inTags ? (
              <Tags
                clock={clock}
                summary={summary}
                files={everything}
                projects={projects}
                hrefOf={(tag) =>
                  libraryHref({ ...cleared, tag, untagged: tag === null }, role)
                }
              />
            ) : view.items.length === 0 ? (
              view.failed ? (
                failure
              ) : view.settled ? (
                isNarrowed(query, role) ? (
                  <div className="state" role="status">
                    <h2>No files match</h2>
                    <button
                      type="button"
                      className="button"
                      onClick={() => go(cleared)}
                    >
                      {filters.length === 0 ? "Clear search" : "Clear filters"}
                    </button>
                  </div>
                ) : (
                  <div className="state">
                    <h2>No files</h2>
                    <button
                      type="button"
                      className="button button-primary"
                      onClick={() => chooserRef.current?.click()}
                    >
                      Upload
                    </button>
                    {query.mine && defaultMine(role) ? (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => go({ ...query, mine: false })}
                      >
                        Show everyone&apos;s files
                      </button>
                    ) : null}
                  </div>
                )
              ) : null
            ) : inList ? (
              <List
                ref={gridRef}
                active={active}
                files={view.items}
                clock={clock}
                needle={needle}
                tag={query.tag}
                picked={picked}
                hrefOf={hrefOf}
              />
            ) : (
              <Grid
                ref={gridRef}
                active={active}
                plan={plan}
                measures={measures}
                clock={clock}
                look={look}
                needle={needle}
                captions={captions}
                picked={picked}
                projects={projects}
                opened={opened}
                hrefOf={hrefOf}
                tagHrefOf={tagHrefOf}
              />
            )}
            {/* Files known from other lists show, but they may not be all. */}
            {view.failed && view.items.length > 0 ? failure : null}
            {more ? <div ref={sentinel} className="sentinel" /> : null}
          </div>
        </main>
        {(picked.size > 0 || picking) && !deleting ? (
          <div
            className="picked-bar"
            role="toolbar"
            aria-label="Selected files"
          >
            <span role="status">
              {picked.size === 0 ? "Choose files" : plural(picked.size)}
              <span className="visually-hidden"> selected</span>
            </span>
            {picked.size > 0 ? (
              <button type="button" onClick={() => void copyLinks(pickedFiles)}>
                {picked.size === 1 ? "Copy link" : "Copy links"}
              </button>
            ) : null}
            {pickedFiles.some(canManage) ? (
              <>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={(event) =>
                    setMenu({
                      anchor: anchorTo(event.currentTarget),
                      ids: [...picked],
                      shown: null,
                      page: "tags",
                    })
                  }
                >
                  Tags
                </button>
                <button
                  type="button"
                  aria-haspopup="menu"
                  onClick={(event) =>
                    setMenu({
                      anchor: anchorTo(event.currentTarget),
                      ids: [...picked],
                      shown: null,
                      page: "access",
                    })
                  }
                >
                  Access
                </button>
                <button
                  type="button"
                  className="picked-danger"
                  onClick={() => setDeleting(pickedFiles.filter(canManage))}
                >
                  Delete
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="picked-close"
              aria-label="Clear selection"
              onClick={clearPicked}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        ) : null}
      </div>
      {/* Outside the library, so it also shows over the settings pages. */}
      <UploadTray queue={queue} />

      {active && file && openSet ? (
        <Viewer
          set={openSet}
          file={file}
          sizeOf={(each) =>
            each.dimensions ?? records.get(each.id)?.dimensions ?? null
          }
          clock={clock}
          tags={tags}
          ownerName={ownerName(file)}
          isOwner={file.owner_id === user.id}
          canManage={openSet.files.every(canManage)}
          strip={strip}
          previous={previous}
          next={next}
          compare={compare}
          onCompare={changeCompare}
          info={info}
          onInfo={setInfo}
          from={from.current}
          onGone={keepGhost}
          onGo={open}
          onClose={close}
          onCopyLink={(files) =>
            files.length === 2
              ? copyComparison({ after: files[0]!, before: files[1]! }, true)
              : copyLinks(files, { quiet: true })
          }
          onAccess={(visibility) => applyAccess(openSet.files, visibility)}
          onTag={(operation, tag) => applyTag(openSet.files, operation, tag)}
          onMore={(anchor) =>
            setMenu({
              anchor,
              ids: openSet.files.map((each) => each.id),
              shown: file.id,
              page: "main",
            })
          }
          covered={covered}
        />
      ) : null}

      {filterMenu ? (
        <FilterPanel
          anchor={filterMenu}
          query={query}
          layout={layout}
          others={people.length > 1 || !isAdmin}
          narrowed={filters.length > 0}
          onLayout={onLayout}
          onQuery={(next) => go(next)}
          onClear={() => {
            go({ ...cleared, q: query.q });
            setFilterMenu(null);
          }}
          onSelect={() => setPicking(true)}
          onClose={() => setFilterMenu(null)}
        />
      ) : null}

      {menu && count > 0 ? (
        <Menu
          key={menu.page}
          label={menuSet?.name ?? menuOne?.name ?? plural(count)}
          role={menu.page === "tags" ? "dialog" : "menu"}
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          className={menu.page === "tags" ? "menu-tags" : ""}
        >
          {menu.page === "tags" ? (
            <TagPicker
              files={menuManaged}
              tags={tags}
              onChange={(operation, tag) =>
                applyTag(menuManaged, operation, tag)
              }
            />
          ) : menu.page === "access" ? (
            ACCESS_ORDER.map((value) => (
              <MenuItem
                key={value}
                checked={menuManaged.every((each) => each.visibility === value)}
                onSelect={run(() => applyAccess(menuManaged, value))}
              >
                {accessPhrase(
                  value,
                  menuManaged.every((each) => each.owner_id === user.id),
                )}
              </MenuItem>
            ))
          ) : menu.page === "owner" ? (
            people
              .filter((person) => person.active)
              .map((person) => (
                <MenuItem
                  key={person.id}
                  checked={menuFiles[0]!.owner_id === person.id}
                  onSelect={run(() => {
                    if (menuFiles[0]!.owner_id !== person.id)
                      report(transferTo(store, menuFiles[0]!, person.id));
                  })}
                >
                  {person.username}
                </MenuItem>
              ))
          ) : (
            <>
              {menuOne && !file ? (
                <MenuItem hint="Space" onSelect={run(() => open(menuOne.id))}>
                  Open
                </MenuItem>
              ) : null}
              {menuOne && (file || !menuSet) ? (
                <MenuItem
                  onSelect={run(() => {
                    window.open(menuOne.preview_url, "_blank");
                  })}
                >
                  Open share page
                </MenuItem>
              ) : null}
              {/* The one on screen comes first, and has the key. */}
              {comparing ? copyPair : null}
              {menuOne ? (
                <MenuItem
                  hint={comparing ? undefined : "⌘C"}
                  onSelect={run(() => void copyLinks([menuOne]))}
                >
                  Copy link
                </MenuItem>
              ) : null}
              {comparing ? null : copyPair}
              {count > 1 ? (
                <MenuItem
                  hint={menuOne ? undefined : "⌘C"}
                  onSelect={run(() => void copyLinks(menuFiles))}
                >
                  {`Copy ${count} links`}
                </MenuItem>
              ) : null}
              {menuSet &&
              (hasBoth(menuSet, "ages") || hasBoth(menuSet, "looks")) ? (
                <MenuItem
                  onSelect={run(
                    () =>
                      void copyText(
                        toMarkdown(menuSet),
                        "Table copied",
                        "Couldn't copy the table",
                      ),
                  )}
                >
                  Copy as Markdown table
                </MenuItem>
              ) : null}
              {menuSet && !file ? null : (
                <MenuItem
                  onSelect={run(
                    () =>
                      void copyLinks(menuOne ? [menuOne] : menuFiles, {
                        direct: true,
                      }),
                  )}
                >
                  {menuOne ? "Copy direct link" : `Copy ${count} direct links`}
                </MenuItem>
              )}
              <MenuItem onSelect={run(() => download(menuFiles))}>
                {count === 1 ? "Download" : `Download ${count} files`}
              </MenuItem>
              {file || picked.size > 0 ? null : (
                <MenuItem
                  hint="X"
                  onSelect={run(() => toggle(menuFiles[0]!.id))}
                >
                  Select
                </MenuItem>
              )}
              {menuManaged.length > 0 ? (
                <>
                  <div className="menu-divider" />
                  <MenuItem
                    hint={<Icon name="forward" size={16} />}
                    onSelect={() => setMenu({ ...menu, page: "tags" })}
                  >
                    Tags
                  </MenuItem>
                  <MenuItem
                    hint={<Icon name="forward" size={16} />}
                    onSelect={() => setMenu({ ...menu, page: "access" })}
                  >
                    Access
                  </MenuItem>
                  {isAdmin && menuOne && (count === 1 || file) ? (
                    <MenuItem
                      hint={<Icon name="forward" size={16} />}
                      onSelect={() =>
                        setMenu({ ...menu, ids: [menuOne.id], page: "owner" })
                      }
                    >
                      Owner
                    </MenuItem>
                  ) : null}
                </>
              ) : null}
              {record?.sha256 ? (
                <MenuItem
                  onSelect={run(
                    () =>
                      void copyText(
                        record.sha256,
                        "SHA-256 copied",
                        "Couldn't copy the SHA-256",
                      ),
                  )}
                >
                  Copy SHA-256
                </MenuItem>
              ) : null}
              {menuManaged.length > 0 ? (
                <>
                  <div className="menu-divider" />
                  {file && count > 1 && menuOne && canManage(menuOne) ? (
                    <MenuItem
                      danger
                      onSelect={run(() => setDeleting([menuOne]))}
                    >
                      Delete this file
                    </MenuItem>
                  ) : null}
                  <MenuItem
                    danger
                    onSelect={run(() => setDeleting(menuManaged))}
                  >
                    {menuManaged.length === 1
                      ? "Delete"
                      : `Delete ${menuManaged.length} files`}
                  </MenuItem>
                </>
              ) : null}
            </>
          )}
        </Menu>
      ) : null}

      {deleting ? (
        <DeleteDialog
          files={deleting}
          clock={clock}
          onClose={() => setDeleting(null)}
          onDelete={async () => {
            const problem = await deleteFiles(store, deleting);
            void store.loadSummary(query.mine);
            // Back can have left the page, and this dialog with it.
            if (deletingRef.current !== deleting) {
              if (problem) warn(problem);
              return problem;
            }
            if (problem) return problem;
            const gone = new Set(deleting.map((each) => each.id));
            const kept = (files: FileMetadata[]) =>
              files.find((each) => !gone.has(each.id));
            const from = units.findIndex((files) =>
              files.some((each) => gone.has(each.id)),
            );
            const left =
              units.slice(Math.max(0, from)).map(kept).find(Boolean) ??
              (from > 0 ? kept(units[from - 1]!) : undefined);
            setDeleting(null);
            anchorId.current = left?.id ?? null;
            clearPicked();
            if (file && gone.has(file.id)) {
              // The rest of the set first, then whatever is beside it.
              const after =
                kept(openSet?.files ?? []) ??
                [next, previous].flatMap((each) =>
                  each ? (kept(each.files) ?? []) : [],
                )[0];
              go(query, { open: after?.id ?? null, replace: true });
            }
            return null;
          }}
        />
      ) : null}

      {choosing ? (
        <UploadSheet
          files={choosing}
          tag={query.tag}
          tags={tags}
          onClose={() => setChoosing(null)}
          onUpload={(requests, tags, visibility) => {
            queue.add(requests, tags, visibility);
            setChoosing(null);
          }}
        />
      ) : null}
      {dragging ? (
        <div className="drop">
          <p>
            {query.tag ? `Drop to upload to ${query.tag}` : "Drop to upload"}
          </p>
        </div>
      ) : null}
      {toast ? (
        <div className="toast" role="status">
          {toast.text}
        </div>
      ) : null}
    </>
  );
}

/** The tile an arrow key leads to, by where tiles actually are on screen. */
function neighbour(
  items: HTMLElement[],
  current: number,
  key: string,
): HTMLElement | null {
  if (key === "ArrowLeft") return items[current - 1] ?? null;
  if (key === "ArrowRight") return items[current + 1] ?? null;
  const from = items[current]!.getBoundingClientRect();
  const down = key === "ArrowDown";
  const middle = from.left + from.width / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  const candidates = down
    ? items.slice(current + 1)
    : items.slice(0, current).reverse();
  for (const item of candidates) {
    const box = item.getBoundingClientRect();
    const away = down ? box.bottom - from.bottom : from.bottom - box.bottom;
    if (away < from.height / 3) continue;
    // Rows come in order, so once past the nearest row nothing is closer.
    if (best && away > bestScore + from.height) break;
    const score = away * 4 + Math.abs(box.left + box.width / 2 - middle);
    if (score < bestScore) {
      best = item;
      bestScore = score;
    }
  }
  return best;
}
