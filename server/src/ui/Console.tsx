"use client";

import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  AuthProvider,
  useAuth,
  type UnauthenticatedReason,
  withoutTask,
} from "@/lib/auth-context";
import type { Clock } from "@/lib/batches";
import { ClockContext } from "@/lib/clock-context";
import {
  LAYOUT_COOKIE,
  TIME_ZONE_COOKIE,
  type ConsoleData,
} from "@/lib/console-data";
import { changesAreUnsaved, LibraryStore } from "@/lib/library-store";
import {
  currentHref,
  InitialHrefContext,
  page,
  splitHref,
  useHref,
} from "@/lib/location";
import { ResponseCache, ResponseCacheContext } from "@/lib/response-cache";
import { uploadsAreUnfinished } from "@/lib/uploads";
import { onSessionReplaced, settleSession } from "@/lib/api";
import { clickWasHeard } from "@/lib/early-click";

import {
  AdminGate,
  SettingsSide,
  SideContext,
  type SettingsSection,
} from "./ConsoleShell";
import { Library, type LibraryLayout } from "./library/Library";

const loadAccount = () => import("./AccountSecurity");
const loadKeys = () => import("./ApiKeys");
const loadPeople = () => import("./UsersDirectory");
const loadStorage = () => import("./Storage");

const Account = dynamic(() => loadAccount().then((m) => m.AccountSecurity));
const Keys = dynamic(() => loadKeys().then((m) => m.ApiKeysView));
const People = dynamic(() => loadPeople().then((m) => m.UsersDirectory));
const Storage = dynamic(() => loadStorage().then((m) => m.Storage));

const YEAR_SECONDS = 365 * 24 * 60 * 60;

function remember(name: string, value: string): void {
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${YEAR_SECONDS}; SameSite=Lax`;
}

function sectionOf(path: string): SettingsSection | "files" {
  const name = path.slice(1);
  return name === "account" ||
    name === "keys" ||
    name === "users" ||
    name === "system"
    ? name
    : "files";
}

/** Dates start in the zone the server used, then move to the browser's own. */
function useClock(data: ConsoleData): Clock {
  const [clock, setClock] = useState<Clock>({
    now: data.now,
    timeZone: data.timeZone,
  });
  useEffect(() => {
    const settle = () => {
      const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
      if (timeZone !== data.timeZone) remember(TIME_ZONE_COOKIE, timeZone);
      setClock((current) =>
        current.timeZone === timeZone &&
        new Date(current.now).toDateString() === new Date().toDateString()
          ? current
          : { now: Date.now(), timeZone },
      );
    };
    settle();
    window.addEventListener("focus", settle);
    return () => window.removeEventListener("focus", settle);
  }, [data.timeZone]);
  return clock;
}

function Workspace({
  data,
  loadedAt,
}: {
  data: ConsoleData;
  loadedAt: number;
}) {
  const { user, role } = useAuth();
  const { path } = splitHref(useHref());
  const section = sectionOf(path);
  const inFiles = section === "files";
  const clock = useClock(data);
  const [cache] = useState(
    () =>
      new ResponseCache(
        // Answers belong to the identity the server saw, and to no one else.
        data.me?.user?.id === user.id && data.me.role === role
          ? data.responses
          : {},
        loadedAt,
      ),
  );
  const [store] = useState(() => new LibraryStore(cache, user));
  const [layout, setLayout] = useState<LibraryLayout>(data.layout);
  const [sideOpen, setSideOpen] = useState(false);
  const sideOpener = useRef<HTMLElement | null>(null);
  const openSide = useCallback(() => {
    // Read now, because the page behind is about to lose its focus.
    sideOpener.current = document.activeElement as HTMLElement | null;
    setSideOpen(true);
  }, []);
  useEffect(() => {
    if (!sideOpen) return;
    return () => sideOpener.current?.focus({ preventScroll: true });
  }, [sideOpen]);
  const closeSide = useCallback(() => setSideOpen(false), []);

  // The library stays mounted behind settings, so going back is instant and
  // lands on the same spot.
  const [visited, setVisited] = useState(inFiles);
  if (inFiles && !visited) setVisited(true);
  const filesHref = useRef("/files");
  const filesScroll = useRef(0);
  const href = useHref();
  if (inFiles) filesHref.current = href;
  useEffect(() => {
    if (!inFiles) return;
    const record = () => {
      filesScroll.current = window.scrollY;
    };
    window.addEventListener("scroll", record, { passive: true });
    return () => window.removeEventListener("scroll", record);
  }, [inFiles]);
  const settled = useRef(false);
  useLayoutEffect(() => {
    if (settled.current) window.scrollTo(0, inFiles ? filesScroll.current : 0);
    settled.current = true;
  }, [inFiles, section]);

  useEffect(() => {
    store.open();
    const stopListening = onSessionReplaced(() => store.dispose());
    return () => {
      stopListening();
      store.dispose();
    };
  }, [store]);

  // Without this the browser leaves the page to open a file dropped on it.
  useEffect(() => {
    const hold = (event: DragEvent) => {
      if (
        event.defaultPrevented ||
        !event.dataTransfer?.types.includes("Files")
      )
        return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", hold);
    window.addEventListener("drop", hold);
    return () => {
      window.removeEventListener("dragover", hold);
      window.removeEventListener("drop", hold);
    };
  }, []);

  // The other pages are small. Having them ready makes every click immediate.
  useEffect(() => {
    const warm = () => {
      const pages: Array<() => Promise<unknown>> = [loadAccount, loadKeys];
      if (role === "admin") pages.push(loadPeople, loadStorage);
      // One that fails is loaded again when it is opened.
      for (const load of pages) load().catch(() => undefined);
    };
    const timer = setTimeout(warm, 800);
    return () => clearTimeout(timer);
  }, [role]);

  return (
    <ResponseCacheContext.Provider value={cache}>
      <SideContext.Provider value={openSide}>
        <div
          className="console"
          onClickCapture={(event) => clickWasHeard(event.nativeEvent)}
        >
          {visited ? (
            <Library
              active={inFiles}
              store={store}
              clock={clock}
              layout={layout}
              onLayout={(next) => {
                remember(LAYOUT_COOKIE, next);
                setLayout(next);
              }}
              sideOpen={sideOpen && inFiles}
              onSideClose={closeSide}
            />
          ) : null}
          {inFiles ? null : (
            <>
              <SettingsSide
                active={section}
                filesHref={filesHref.current}
                open={sideOpen}
                onClose={closeSide}
              />
              <main className="main" inert={sideOpen}>
                <ClockContext.Provider value={clock}>
                  {section === "account" ? (
                    <Account />
                  ) : section === "keys" ? (
                    <Keys />
                  ) : (
                    <AdminGate>
                      {section === "users" ? <People /> : <Storage />}
                    </AdminGate>
                  )}
                </ClockContext.Provider>
              </main>
            </>
          )}
        </div>
      </SideContext.Provider>
    </ResponseCacheContext.Provider>
  );
}

/** The whole signed-in area, started with what the server already knew. */
export function Console({ data }: { data: ConsoleData }) {
  // The answers sent with the page are as old as the page, also when another
  // tab changes who is signed in and changes back.
  const [loadedAt] = useState(() => Date.now());
  const { signedOut } = data;
  const onUnauthenticated = useCallback(
    (reason: UnauthenticatedReason) => {
      // Signing in returns to the same place. Only after signing out does the
      // address stop saying what was looked for there.
      const here = currentHref() + window.location.hash;
      const next =
        reason === "signed-out" && !signedOut ? withoutTask(here) : here;
      const params = new URLSearchParams({ next });
      if (reason === "session-expired") params.set("expired", "1");
      if (uploadsAreUnfinished() || changesAreUnsaved())
        params.set("unsaved", "1");
      // Nobody is signed in, so what was still waiting to be sent ends here.
      settleSession({ replaced: true });
      page.leaveTo(`/login?${params.toString()}`);
    },
    [signedOut],
  );
  return (
    <InitialHrefContext.Provider value={data.href}>
      <AuthProvider
        initial={data.me}
        signedOut={data.signedOut}
        onUnauthenticated={onUnauthenticated}
      >
        <Workspace data={data} loadedAt={loadedAt} />
      </AuthProvider>
    </InitialHrefContext.Provider>
  );
}
