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

import { apiFetch, isApiError, onSessionReplaced } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import {
  columnsFor,
  portraitColumnsFor,
  hourLabel,
  repeatsNames,
  spanFor,
  toBatches,
  type Batch,
  type Clock,
} from "@/lib/batches";
import {
  changeTag,
  deleteFiles,
  otherTags,
  setAccess,
  transferTo,
} from "@/lib/file-actions";
import {
  ACCESS,
  ACCESS_ORDER,
  accessPhrase,
  awaitsThumbnail,
  rawPath,
} from "@/lib/file-view";
import {
  defaultMine,
  filesApiPath,
  isNarrowed,
  isPattern,
  libraryHref,
  parseLibraryQuery,
  tagsApiPath,
  type Kind,
  type LibraryQuery,
} from "@/lib/library-query";
import type { LibraryStore } from "@/lib/library-store";
import {
  cameByHistory,
  goUp,
  navigate,
  splitHref,
  useHref,
} from "@/lib/location";
import { plainSpaces } from "@/lib/names";
import { useResponseCache } from "@/lib/response-cache";
import type { FileMetadata, PublicUser, Visibility } from "@/lib/types";
import { UploadQueue } from "@/lib/uploads";
import { PageHead } from "@/ui/ConsoleShell";
import { Icon } from "@/ui/icons";
import { anchorTo, Menu, MenuItem, type MenuAnchor } from "@/ui/Menu";

import { DeleteDialog } from "./DeleteDialog";
import { useClosedNames } from "./FileName";
import { TagPicker } from "./TagPicker";
import { TagSide } from "./TagSide";
import { BatchHead, Row, Tile } from "./Tiles";
import { UploadSheet, UploadTray } from "./Uploads";
import { Viewer } from "./Viewer";

export type LibraryLayout = "grid" | "list";

const KINDS: Array<{ value: Kind | null; label: string }> = [
  { value: null, label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Videos" },
  { value: "other", label: "Other" },
];

// Before the browser reports its width, send enough tiles for a wide screen
// and let the stylesheet hide the ones that don't fit.
const UNMEASURED_TILES = 20;
const EAGER_TILES = 12;

function useWidth(): [(element: HTMLElement | null) => void, number | null] {
  const [width, setWidth] = useState<number | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    if (!element || typeof ResizeObserver === "undefined") return;
    if (element.clientWidth > 0) setWidth(element.clientWidth);
    observer.current = new ResizeObserver(([entry]) => {
      const next = Math.round(entry!.contentRect.width);
      // Hidden behind another page it has no width. Keep the last one.
      if (next > 0) setWidth(next);
    });
    observer.current.observe(element);
  }, []);
  return [ref, width];
}

interface OpenMenu {
  anchor: MenuAnchor;
  ids: string[];
  page: "main" | "tags" | "access" | "owner";
}

interface LibraryProps {
  /** False while another page is showing. The library stays mounted. */
  active: boolean;
  store: LibraryStore;
  clock: Clock;
  layout: LibraryLayout;
  onLayout: (layout: LibraryLayout) => void;
  sideOpen: boolean;
  onSideClose: () => void;
}

interface Toast {
  text: string;
  problem: boolean;
}

export function Library({
  active,
  store,
  clock,
  layout,
  onLayout,
  sideOpen,
  onSideClose,
}: LibraryProps) {
  const { user, role, isAdmin } = useAuth();
  const cache = useResponseCache();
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
  const [attempt, setAttempt] = useState(0);
  const anchorId = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const chooserRef = useRef<HTMLInputElement>(null);
  const filterRef = useRef<HTMLButtonElement>(null);
  const [measure, width] = useWidth();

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
      }: { open?: string | null; replace?: boolean } = {},
    ) =>
      navigate(libraryHref(next, role, open, params), {
        replace,
        above: open !== null,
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

  const byTag = !query.tag && !query.untagged;
  const batches = useMemo(
    () => toBatches(view.items, clock, { byTag }),
    [view.items, clock, byTag],
  );
  const columns = width === null ? null : columnsFor(width);
  const portraitColumns = width === null ? null : portraitColumnsFor(width);
  // Inside a tag or a search every file is wanted. The full library shows the
  // newest of each batch, so one large upload can't bury the rest.
  const clamps = byTag && query.q.trim() === "";
  const limitFor = useCallback(
    (batch: Batch): number => {
      if (!clamps || opened.has(batch.key)) return Infinity;
      if (columns === null || portraitColumns === null) return UNMEASURED_TILES;
      return batch.portrait ? portraitColumns : Math.max(6, columns * 2);
    },
    [clamps, opened, columns, portraitColumns],
  );
  const visible = useMemo(
    () =>
      layout === "list"
        ? view.items
        : batches.flatMap((batch) =>
            opened.has(batch.key) || limitFor(batch) >= batch.files.length
              ? batch.files
              : batch.files.slice(0, limitFor(batch)),
          ),
    [layout, view.items, batches, opened, limitFor],
  );
  // The viewer walks through every file, also those a batch has folded away.
  const ordered = useMemo(
    () =>
      layout === "list" ? view.items : batches.flatMap((batch) => batch.files),
    [layout, view.items, batches],
  );
  useClosedNames(listRef, visible);
  // Names the list on screen, whichever file is open over it.
  const list = filesApiPath(query);
  const shelf = filesApiPath({ ...query, q: "" });
  const needle =
    query.q.trim() && !isPattern(query.q)
      ? plainSpaces(query.q.trim()).toLocaleLowerCase("en-US")
      : "";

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

  const at = file ? ordered.findIndex((each) => each.id === file.id) : -1;
  const previous = at > 0 ? ordered[at - 1]! : null;
  const next = at !== -1 ? (ordered[at + 1] ?? null) : null;
  const ahead = useMemo(
    () => [next, previous].filter((each) => each !== null),
    [next, previous],
  );
  const nearEnd = at !== -1 && at > ordered.length - 6;
  useEffect(() => {
    if (nearEnd && more) void store.loadMore(query);
    // Each step along the last files asks again, in case a page failed.
  }, [at, nearEnd, more, store, query]);

  const open = useCallback(
    (id: string) => go(query, { open: id, replace: selected !== null }),
    [go, query, selected],
  );
  /** Keeps the keyboard's place when what it was on has gone away. */
  const focusFile = useCallback((id: string | null) => {
    requestAnimationFrame(() => {
      const now = document.activeElement;
      if (now && now !== document.body && now.isConnected) return;
      const link = (at: string) =>
        listRef.current?.querySelector<HTMLElement>(`${at} a`);
      const element = link(`[data-id="${id}"]`) ?? link("[data-id]");
      element?.focus({ preventScroll: true });
      if (id) element?.scrollIntoView({ block: "nearest" });
    });
  }, []);
  const close = useCallback(
    () => goUp(libraryHref(query, role, null, params)),
    [query, role, params],
  );
  const lastOpen = useRef<string | null>(null);
  useEffect(() => {
    // However it was closed, the Back button included.
    if (active && !selected && lastOpen.current) focusFile(lastOpen.current);
    lastOpen.current = active ? selected : null;
  }, [active, selected, focusFile]);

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

  const copyLinks = useCallback(
    async (
      files: FileMetadata[],
      { direct = false, quiet = false } = {},
    ): Promise<boolean> => {
      if (files.length === 0) return false;
      const links = files.map((each) =>
        direct ? each.raw_url : each.preview_url,
      );
      try {
        await navigator.clipboard.writeText(links.join("\n"));
        if (!quiet)
          say(
            files.length === 1 ? "Link copied" : `${files.length} links copied`,
          );
        return true;
      } catch {
        warn(
          files.length === 1
            ? `Couldn't copy. The link is ${links[0]}`
            : "Couldn't copy the links",
        );
        return false;
      }
    },
    [say, warn],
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

  const toggle = useCallback((id: string) => {
    anchorId.current = id;
    setPicked((current) => {
      const updated = new Set(current);
      if (!updated.delete(id)) updated.add(id);
      return updated;
    });
  }, []);
  const clearPicked = useCallback(() => {
    setPicked(new Set());
    setPicking(false);
    focusFile(anchorId.current);
  }, [focusFile]);
  const pickThrough = (id: string) => {
    const from = visible.findIndex((each) => each.id === anchorId.current);
    const to = visible.findIndex((each) => each.id === id);
    if (from === -1 || to === -1) return toggle(id);
    const [start, end] = from < to ? [from, to] : [to, from];
    setPicked(
      new Set([
        ...picked,
        ...visible.slice(start, end + 1).map((each) => each.id),
      ]),
    );
  };

  const idAt = (target: EventTarget): string | null =>
    (target as HTMLElement).closest<HTMLElement>("[data-id]")?.dataset.id ??
    null;

  const onListClick = (event: React.MouseEvent) => {
    const id = idAt(event.target);
    if (!id) return;
    const action = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-action]",
    )?.dataset.action;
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
    setMenu({
      anchor,
      ids: picked.has(id) ? [...picked] : [id],
      page: "main",
    });
  const openMenuRef = useRef(openMenu);
  openMenuRef.current = openMenu;

  const onListContextMenu = (event: React.MouseEvent) => {
    const id = idAt(event.target);
    if (!id) return;
    event.preventDefault();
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
    choosing !== null ||
    sideOpen;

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
      if (target.closest("input, textarea, select, .menu, [role=dialog]"))
        return;
      const focused = target.closest<HTMLElement>("[data-id]");
      const id = focused?.dataset.id ?? null;
      const chosen = picked.size > 0 ? [...picked] : id ? [id] : [];
      if (event.key === "Escape" && (picked.size > 0 || picking)) {
        event.preventDefault();
        clearPicked();
      } else if (command && event.key === "a") {
        event.preventDefault();
        setPicked(new Set(visible.map((each) => each.id)));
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
        if (event.shiftKey || picked.size > 0) toggle(id);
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
        const files = filesFor(chosen).filter(canManage);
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
    covered,
    selected,
    picked,
    picking,
    visible,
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

  // Members start on their own files, so say so.
  const ownOnly = query.mine && defaultMine(role);
  const title =
    query.tag ??
    (query.untagged ? "Untagged" : ownOnly ? "My files" : "All files");
  const search = (text: string) => {
    typing.current = true;
    go({ ...query, q: text }, { replace: true });
  };
  const cleared: LibraryQuery = {
    ...query,
    q: "",
    kind: null,
    visibility: null,
    archive: null,
    mine: defaultMine(role),
  };
  const filters: Array<{ label: string; without: LibraryQuery }> = [];
  if (query.visibility)
    filters.push({
      label: ACCESS[query.visibility].short,
      without: { ...query, visibility: null },
    });
  if (query.mine !== defaultMine(role))
    filters.push({
      label: query.mine ? "Mine" : "Everyone's",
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
  let index = 0;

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

  const renderFile = (each: FileMetadata, timed = false) => {
    const shared = {
      file: each,
      href: libraryHref(query, role, each.id),
      picked: picked.has(each.id),
      needle,
      eager: index++ < EAGER_TILES,
    };
    return layout === "list" ? (
      <Row key={each.id} {...shared} clock={clock} tag={query.tag} />
    ) : (
      <Tile
        key={each.id}
        {...shared}
        time={timed ? hourLabel(each.created_at, clock) : null}
      />
    );
  };

  return (
    <>
      <div className="side-slot" hidden={!active} inert={file !== null}>
        <TagSide
          query={query}
          summary={summary}
          open={sideOpen}
          onClose={onSideClose}
          onHint={(target) => void store.load(target)}
        />
      </div>
      <main
        className="main library"
        hidden={!active}
        inert={file !== null || sideOpen}
      >
        <PageHead title={title}>
          <div
            className="search library-search"
            data-open={searching || query.q !== "" || undefined}
          >
            <Icon name="search" size={18} />
            <input
              ref={searchRef}
              className="input"
              type="search"
              placeholder="Search"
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
                  if (query.q) search("");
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
            {query.q ? (
              <button
                type="button"
                className="search-clear"
                aria-label="Clear search"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  search("");
                  searchRef.current?.focus();
                }}
              >
                <Icon name="close" size={16} />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className="icon-button phone-only"
            aria-label="Search"
            onClick={() => {
              setSearching(true);
              requestAnimationFrame(() => searchRef.current?.focus());
            }}
          >
            <Icon name="search" />
          </button>
          <button
            type="button"
            className="button button-primary phone-hidden"
            onClick={() => chooserRef.current?.click()}
          >
            Upload
          </button>
          <button
            type="button"
            className="icon-button phone-only"
            aria-label="Upload"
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
        </PageHead>
        <div className="filters">
          <div className="tabs" role="group" aria-label="Kind of file">
            {KINDS.map(({ value, label }) => (
              <button
                key={label}
                type="button"
                className="tab steady"
                data-text={label}
                aria-pressed={query.kind === value}
                onPointerEnter={() =>
                  void store.load({ ...query, kind: value })
                }
                onClick={() => go({ ...query, kind: value })}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="filters-end">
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
            <button
              type="button"
              className="tab select-toggle"
              aria-pressed={picking}
              onClick={() => (picking ? clearPicked() : setPicking(true))}
            >
              {picking ? "Done" : "Select"}
            </button>
            <button
              ref={filterRef}
              type="button"
              className="tab filter-button"
              aria-haspopup="menu"
              aria-expanded={filterMenu !== null}
              onClick={(event) =>
                setFilterMenu(anchorTo(event.currentTarget, "end"))
              }
            >
              Filter
              <Icon name="down" size={16} />
            </button>
            <div
              className="layout-switch phone-hidden"
              role="group"
              aria-label="Layout"
            >
              <button
                type="button"
                aria-label="Grid"
                title="Grid"
                aria-pressed={layout === "grid"}
                onClick={() => onLayout("grid")}
              >
                <Icon name="grid" />
              </button>
              <button
                type="button"
                aria-label="List"
                title="List"
                aria-pressed={layout === "list"}
                onClick={() => onLayout("list")}
              >
                <Icon name="list" />
              </button>
            </div>
          </div>
        </div>

        {picked.size > 0 && !deleting ? (
          <div
            className="picked-bar"
            role="toolbar"
            aria-label="Selected files"
          >
            <span role="status">
              {picked.size}
              <span className="picked-word"> selected</span>
            </span>
            <button
              type="button"
              className="picked-main"
              onClick={() => void copyLinks(pickedFiles)}
            >
              {picked.size === 1 ? "Copy link" : "Copy links"}
            </button>
            {pickedFiles.some(canManage) ? (
              <>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={(event) =>
                    setMenu({
                      anchor: anchorTo(event.currentTarget),
                      ids: [...picked],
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

        <div
          ref={listRef}
          className="library-body"
          data-picking={picking || picked.size > 0 || undefined}
          onClick={onListClick}
          onContextMenu={onListContextMenu}
          onDragStart={onListDragStart}
        >
          {view.items.length === 0 ? (
            view.failed ? (
              failure
            ) : view.settled ? (
              isNarrowed(query, role) ? (
                <div className="state">
                  <h2>No files match</h2>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => go(cleared)}
                  >
                    {filters.length === 0 && !query.kind
                      ? "Clear search"
                      : "Clear filters"}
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
                  {ownOnly ? (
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
            ) : (
              <p className="visually-hidden" role="status">
                Loading…
              </p>
            )
          ) : layout === "list" ? (
            <div
              className="rows"
              data-one-tag={
                view.items.every(
                  (each) => otherTags(each, query.tag).length === 0,
                ) || undefined
              }
            >
              <div className="rows-head" aria-hidden="true">
                <span>Name</span>
                <span>Tag</span>
                <span>Size</span>
                <span>Uploaded</span>
              </div>
              <ul>{view.items.map((each) => renderFile(each))}</ul>
            </div>
          ) : (
            <div
              ref={measure}
              className="batches"
              style={
                columns === null
                  ? undefined
                  : ({ "--columns": columns } as React.CSSProperties)
              }
            >
              {batches.map((batch, position) => {
                const limit = limitFor(batch);
                const span = spanFor(batch, columns ?? UNMEASURED_TILES);
                const folded = batch.files.length > limit;
                const timed = repeatsNames(batch.files);
                // The last batch may go on past what is loaded.
                const whole = !view.more || position < batches.length - 1;
                return (
                  <section
                    key={batch.key}
                    className="batch"
                    data-portrait={batch.portrait || undefined}
                    data-fold={
                      (clamps && columns === null && !opened.has(batch.key)) ||
                      undefined
                    }
                    style={{ "--span": span } as React.CSSProperties}
                    aria-label={[batch.tag, batch.day]
                      .filter(Boolean)
                      .join(", ")}
                  >
                    <BatchHead
                      batch={batch}
                      needle={needle}
                      tagHref={
                        batch.files[0]!.tags.length <= 1
                          ? libraryHref(
                              {
                                ...query,
                                q: "",
                                tag: batch.files[0]!.tags[0] ?? null,
                                untagged: batch.files[0]!.tags.length === 0,
                              },
                              role,
                            )
                          : null
                      }
                      onOpenTag={() =>
                        go({
                          ...query,
                          q: "",
                          tag: batch.files[0]!.tags[0] ?? null,
                          untagged: batch.files[0]!.tags.length === 0,
                        })
                      }
                    >
                      {folded || (clamps && opened.has(batch.key)) ? (
                        <button
                          type="button"
                          className="link-button batch-more"
                          onClick={() => {
                            const updated = new Set(opened);
                            if (!updated.delete(batch.key))
                              updated.add(batch.key);
                            setOpened(updated);
                          }}
                        >
                          {opened.has(batch.key)
                            ? "Show less"
                            : whole
                              ? `Show all ${batch.files.length}`
                              : "Show all"}
                        </button>
                      ) : null}
                    </BatchHead>
                    <ul className="tiles">
                      {(folded ? batch.files.slice(0, limit) : batch.files).map(
                        (each) => renderFile(each, timed),
                      )}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
          {/* Files known from other lists show, but they may not be all. */}
          {view.failed && view.items.length > 0 ? failure : null}
          {more ? <div ref={sentinel} className="sentinel" /> : null}
        </div>
      </main>
      {/* Outside the library, so it also shows over the settings pages. */}
      <UploadTray queue={queue} />

      {active && file ? (
        <Viewer
          file={file}
          clock={clock}
          tags={summary?.tags ?? []}
          ownerName={ownerName(file)}
          isOwner={file.owner_id === user.id}
          canManage={canManage(file)}
          previous={previous?.id ?? null}
          next={next?.id ?? null}
          ahead={ahead}
          onGo={open}
          onClose={close}
          onCopyLink={() => copyLinks([file], { quiet: true })}
          onAccess={(visibility) => applyAccess([file], visibility)}
          onTag={(operation, tag) => applyTag([file], operation, tag)}
          onMore={(anchor) => setMenu({ anchor, ids: [file.id], page: "main" })}
          covered={covered}
        />
      ) : null}

      {filterMenu ? (
        <Menu
          label="Filter"
          className="menu-sheet"
          anchor={filterMenu}
          onClose={() => setFilterMenu(null)}
        >
          <p className="label menu-label">Who can open it</p>
          {([null, ...ACCESS_ORDER] as const).map((value) => (
            <MenuItem
              key={value ?? "all"}
              checked={query.visibility === value}
              onSelect={() => {
                go({ ...query, visibility: value });
                setFilterMenu(null);
              }}
            >
              {value ? ACCESS[value].short : "Any access"}
            </MenuItem>
          ))}
          <div className="menu-divider" />
          <p className="label menu-label">Uploaded by</p>
          {[false, true].map((value) => (
            <MenuItem
              key={String(value)}
              checked={query.mine === value}
              onSelect={() => {
                go({ ...query, mine: value });
                setFilterMenu(null);
              }}
            >
              {value ? "Me" : "Everyone"}
            </MenuItem>
          ))}
          <div className="menu-divider" />
          <MenuItem
            multiple
            checked={query.archive === "tar.gz"}
            onSelect={() => {
              go({
                ...query,
                archive: query.archive === "tar.gz" ? null : "tar.gz",
              });
              setFilterMenu(null);
            }}
          >
            Folders only
          </MenuItem>
          {filters.length > 0 ? (
            <MenuItem
              onSelect={() => {
                go({ ...cleared, q: query.q, kind: query.kind });
                setFilterMenu(null);
              }}
            >
              Clear filters
            </MenuItem>
          ) : null}
        </Menu>
      ) : null}

      {menu && count > 0 ? (
        <Menu
          key={menu.page}
          label={count === 1 ? menuFiles[0]!.name : `${count} files`}
          role={menu.page === "tags" ? "dialog" : "menu"}
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          className={menu.page === "tags" ? "menu-tags" : ""}
        >
          {menu.page === "tags" ? (
            <TagPicker
              files={menuManaged}
              tags={summary?.tags ?? []}
              onChange={(operation, tag) =>
                applyTag(menuManaged, operation, tag)
              }
            />
          ) : menu.page === "access" ? (
            ACCESS_ORDER.map((value) => (
              <MenuItem
                key={value}
                checked={menuManaged.every((each) => each.visibility === value)}
                onSelect={() => {
                  applyAccess(menuManaged, value);
                  setMenu(null);
                }}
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
                  onSelect={() => {
                    if (menuFiles[0]!.owner_id !== person.id)
                      report(transferTo(store, menuFiles[0]!, person.id));
                    setMenu(null);
                  }}
                >
                  {person.username}
                </MenuItem>
              ))
          ) : (
            <>
              {file || count > 1 ? null : (
                <MenuItem
                  hint="Space"
                  onSelect={() => {
                    setMenu(null);
                    open(menuFiles[0]!.id);
                  }}
                >
                  Open
                </MenuItem>
              )}
              {count === 1 ? (
                <MenuItem
                  onSelect={() => {
                    window.open(menuFiles[0]!.preview_url, "_blank");
                    setMenu(null);
                  }}
                >
                  Open share page
                </MenuItem>
              ) : null}
              <MenuItem
                hint="⌘C"
                onSelect={() => {
                  void copyLinks(menuFiles);
                  setMenu(null);
                }}
              >
                {count === 1 ? "Copy link" : `Copy ${count} links`}
              </MenuItem>
              <MenuItem
                onSelect={() => {
                  void copyLinks(menuFiles, { direct: true });
                  setMenu(null);
                }}
              >
                {count === 1
                  ? "Copy direct link"
                  : `Copy ${count} direct links`}
              </MenuItem>
              <MenuItem
                onSelect={() => {
                  download(menuFiles);
                  setMenu(null);
                }}
              >
                Download
              </MenuItem>
              {file || picked.size > 0 ? null : (
                <MenuItem
                  hint="X"
                  onSelect={() => {
                    toggle(menuFiles[0]!.id);
                    setMenu(null);
                  }}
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
                  {isAdmin && count === 1 ? (
                    <MenuItem
                      hint={<Icon name="forward" size={16} />}
                      onSelect={() => setMenu({ ...menu, page: "owner" })}
                    >
                      Owner
                    </MenuItem>
                  ) : null}
                </>
              ) : null}
              {file?.sha256 ? (
                <MenuItem
                  onSelect={() => {
                    navigator.clipboard.writeText(file.sha256).then(
                      () => say("SHA-256 copied"),
                      () => warn("Couldn't copy the SHA-256"),
                    );
                    setMenu(null);
                  }}
                >
                  Copy SHA-256
                </MenuItem>
              ) : null}
              {menuManaged.length > 0 ? (
                <>
                  <div className="menu-divider" />
                  <MenuItem
                    danger
                    onSelect={() => {
                      setDeleting(menuManaged);
                      setMenu(null);
                    }}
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
            const from = visible.findIndex((each) => gone.has(each.id));
            const left =
              visible.slice(from).find((each) => !gone.has(each.id)) ??
              visible[from - 1];
            setDeleting(null);
            anchorId.current = left?.id ?? null;
            clearPicked();
            if (file && gone.has(file.id)) {
              const after = next ?? previous;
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
          tags={summary?.tags ?? []}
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
