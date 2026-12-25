"use client";

import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import {
  apiFetch,
  doubtSession,
  isApiError,
  onForbidden,
  onUnauthorized,
  settleSession,
} from "@/lib/api";
import { claimHistory, currentHref, navigate, splitHref } from "@/lib/location";
import {
  safeStorageGet,
  safeStorageRemove,
  safeStorageSet,
} from "@/lib/safe-storage";
import {
  publishSessionChange,
  subscribeSessionChange,
} from "@/lib/session-signal";
import type { MeResponse, PublicUser, Role } from "@/lib/types";

export type UnauthenticatedReason = "signed-out" | "session-expired";

// Non-secret marker: records that a session existed in this browser so a
// dead cookie can be reported as "session expired" instead of "signed out".
export const SESSION_MARKER_KEY = "fs.session-active";

// Per-tab, non-secret identity marker. Unlike localStorage, sessionStorage is
// not shared by sibling tabs, so each mounted console can compare the next
// authoritative identity with the identity whose task URL it currently owns.
export const USER_SCOPE_IDENTITY_KEY = "fs.user-scope-identity";

const USER_SCOPED_TASK_PARAMS = [
  "q",
  "name",
  "tag",
  "untagged",
  "kind",
  "visibility",
  "archive",
  "scope",
  "cursor",
  "prev",
  "sel",
  "pend",
] as const;

// Focus/visibility refreshes are best-effort; anything more frequent than
// this is a request storm, not fresher identity.
const BACKGROUND_REFRESH_MIN_INTERVAL_MS = 30_000;

// Defensive fallback for cookie changes made outside any coordinated app
// flow (no storage/broadcast signal to hear): a low-frequency bounded
// poll while the tab is visible. Real transitions propagate immediately
// via the session-change signal.
const SESSION_POLL_INTERVAL_MS = 60_000;

// Everything else may be waiting to hear who is signed in.
const CHECK_TIMEOUT_MS = 15_000;

export function markSessionActive(): void {
  safeStorageSet(SESSION_MARKER_KEY, "1");
}

function clearSessionMarker(): void {
  safeStorageRemove(SESSION_MARKER_KEY);
}

function hadSession(): boolean {
  return safeStorageGet(SESSION_MARKER_KEY) === "1";
}

function readScopedIdentity(): string | null {
  try {
    return window.sessionStorage.getItem(USER_SCOPE_IDENTITY_KEY);
  } catch {
    return null;
  }
}

function writeScopedIdentity(identity: string): void {
  try {
    window.sessionStorage.setItem(USER_SCOPE_IDENTITY_KEY, identity);
  } catch {
    // Restricted storage still gets the mounted-provider identity boundary.
  }
}

/** An address without what its last person looked for or had open. */
export function withoutTask(href: string): string {
  const [address, ...hash] = href.split(/(?=#)/u);
  const { path, params } = splitHref(address!);
  const had = params.size;
  for (const name of USER_SCOPED_TASK_PARAMS) params.delete(name);
  if (params.size === had) return href;
  const search = params.toString();
  return [search ? `${path}?${search}` : path, ...hash].join("");
}

/** Whether this tab last showed someone else, or the same person as another
 * role. */
export function isNewHere(user: PublicUser): boolean {
  const last = readScopedIdentity();
  return last !== null && last !== `${user.id}:${user.role}`;
}

function clearUserScopedTaskUrl(): void {
  navigate(withoutTask(currentHref()), { replace: true });
}

export interface SignOutResult {
  ok: boolean;
}

interface AuthContextValue {
  user: PublicUser;
  role: Role;
  isAdmin: boolean;
  session: MeResponse["session"];
  signOut: () => Promise<SignOutResult>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthProviderProps {
  children: React.ReactNode;
  onUnauthenticated: (reason: UnauthenticatedReason) => void;
  /** Identity the server rendered this page for, when it could tell. */
  initial?: MeResponse | null;
  /** The server is certain this request had no session. */
  signedOut?: boolean;
}

export function AuthProvider({
  children,
  onUnauthenticated,
  initial = null,
  signedOut = false,
}: AuthProviderProps) {
  const [me, setMe] = useState<MeResponse | null>(initial);
  const [failed, setFailed] = useState(false);
  const [stale, setStale] = useState(false);
  const hasIdentityRef = useRef(false);
  const identityRef = useRef<string | null>(null);
  const reportedRef = useRef(false);
  const mountedRef = useRef(true);
  const inflightRef = useRef<{
    probe: boolean;
    promise: Promise<void>;
  } | null>(null);
  const lastRefreshRef = useRef(0);
  // Counts sign-ins and sign-outs heard from other tabs.
  const sessionRef = useRef(0);
  const onUnauthenticatedRef = useRef(onUnauthenticated);
  onUnauthenticatedRef.current = onUnauthenticated;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      settleSession({ replaced: false });
    };
  }, []);

  const report = useCallback((reason: UnauthenticatedReason) => {
    if (reportedRef.current) return;
    reportedRef.current = true;
    onUnauthenticatedRef.current(reason);
  }, []);

  const refreshWithMode = useCallback(
    async (probe: boolean) => {
      // Collapse concurrent refresh triggers (focus + storage + 403 can all
      // fire together) into one request. Genuine activity arriving during a
      // probe waits for it, then performs its own sliding refresh.
      const current = inflightRef.current;
      if (current) {
        if (probe || !current.probe) return current.promise;
        await current.promise;
      }
      const session = sessionRef.current;
      const task = (async () => {
        try {
          const result = await apiFetch<MeResponse>(
            probe ? "/api/auth/me?probe=1" : "/api/auth/me",
            {
              skipUnauthorizedHandler: true,
              whoever: true,
              signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
            },
          );
          if (!mountedRef.current || session !== sessionRef.current) return;
          if (!result.user) {
            // Legacy service credentials never reach the browser session flow.
            report("signed-out");
            return;
          }
          const nextIdentity = `${result.user.id}:${result.role}`;
          const previousIdentity = identityRef.current ?? readScopedIdentity();
          if (previousIdentity && previousIdentity !== nextIdentity) {
            // This runs before setMe commits the replacement identity. The old
            // subtree cannot re-render from the URL change, and the new keyed
            // subtree can only initialize from the scrubbed route, so no request
            // derived from another user's task state can be issued.
            clearUserScopedTaskUrl();
          }
          // What the last person started and has not been sent yet ends here.
          settleSession({
            replaced:
              hasIdentityRef.current && previousIdentity !== nextIdentity,
          });
          identityRef.current = nextIdentity;
          writeScopedIdentity(nextIdentity);
          if (claimHistory(nextIdentity)) clearUserScopedTaskUrl();
          hasIdentityRef.current = true;
          setMe(result);
          setStale(false);
          setFailed(false);
        } catch (error) {
          if (!mountedRef.current || session !== sessionRef.current) return;
          if (isApiError(error) && error.status === 401) {
            report(hadSession() ? "session-expired" : "signed-out");
          } else if (hasIdentityRef.current) {
            // A failed BACKGROUND refresh must not tear down a working UI:
            // keep the last known identity rendered and say it is stale.
            setStale(true);
          } else {
            setFailed(true);
          }
        } finally {
          lastRefreshRef.current = Date.now();
        }
      })();
      const entry = { probe, promise: task };
      inflightRef.current = entry;
      try {
        return await task;
      } finally {
        if (inflightRef.current === entry) inflightRef.current = null;
      }
    },
    [report],
  );

  const refresh = useCallback(() => refreshWithMode(false), [refreshWithMode]);

  /** Another tab changed who is signed in. An answer already on its way may
   * still be about the last person, so it is not waited for. */
  const restart = useCallback(() => {
    sessionRef.current += 1;
    inflightRef.current = null;
    doubtSession(refresh);
    void refresh();
  }, [refresh]);

  const probe = useCallback(() => refreshWithMode(true), [refreshWithMode]);

  // The server already answered "who is this" for the page it rendered.
  const initialRef = useRef({ initial, signedOut });
  useEffect(() => {
    const { initial: known, signedOut: noSession } = initialRef.current;
    initialRef.current = { initial: null, signedOut: false };
    if (noSession) {
      report(hadSession() ? "session-expired" : "signed-out");
      return;
    }
    if (!known?.user) {
      void refresh();
      return;
    }
    const identity = `${known.user.id}:${known.role}`;
    const previousIdentity = readScopedIdentity();
    const wasOther = claimHistory(identity);
    if (wasOther || (previousIdentity && previousIdentity !== identity))
      clearUserScopedTaskUrl();
    identityRef.current = identity;
    writeScopedIdentity(identity);
    hasIdentityRef.current = true;
    lastRefreshRef.current = Date.now();
    markSessionActive();
  }, [refresh, report]);

  // Signing out on another tab takes the marker away before that is heard of
  // here.
  useEffect(
    () =>
      onUnauthorized(() =>
        report(hadSession() ? "session-expired" : "signed-out"),
      ),
    [report],
  );

  // Authoritative 403s mean the server disagrees with the rendered role —
  // refresh the identity before any further privileged rendering/fan-out.
  useEffect(() => onForbidden(() => void refresh()), [refresh]);

  // Real cross-tab transitions (login, session replacement, logout)
  // publish a changing session version through storage + BroadcastChannel.
  // Refresh immediately — a "recent" identity read is exactly what a
  // possible account switch invalidates, so no interval guard here.
  useEffect(() => subscribeSessionChange(restart), [restart]);

  // A browser can bring back a whole page as it was left, which may have been
  // before someone signed out.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // Low-frequency bounded poll: catches cookie changes that had no
  // coordinated signal at all. Paused while hidden (the visibilitychange
  // refresh catches up on return); interval-guarded against storms.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      if (
        Date.now() - lastRefreshRef.current <
        BACKGROUND_REFRESH_MIN_INTERVAL_MS
      ) {
        return;
      }
      void probe();
    }, SESSION_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [probe]);

  // Identity can drift while this tab is inactive (role changes, another
  // account signing in from a second tab). Refresh on focus/visibility with
  // an interval guard, and immediately on cross-tab session-marker writes.
  useEffect(() => {
    const backgroundRefresh = () => {
      if (
        Date.now() - lastRefreshRef.current <
        BACKGROUND_REFRESH_MIN_INTERVAL_MS
      ) {
        return;
      }
      void refresh();
    };
    const onFocus = () => backgroundRefresh();
    const onVisibility = () => {
      if (document.visibilityState === "visible") backgroundRefresh();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === SESSION_MARKER_KEY) restart();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("storage", onStorage);
    };
  }, [refresh, restart]);

  const signOut = useCallback(async (): Promise<SignOutResult> => {
    try {
      await apiFetch("/api/auth/logout", {
        method: "POST",
        skipUnauthorizedHandler: true,
      });
    } catch (error) {
      if (!(isApiError(error) && error.status === 401)) {
        // Network failure or 5xx: the server session may still be alive.
        // Stay signed in and let the caller surface an actionable error.
        return { ok: false };
      }
      // 401 = the session is verifiably dead; treat as signed out.
    }
    // What was not sent yet was asked about before.
    settleSession({ replaced: true });
    clearSessionMarker();
    // Tell every other tab the session is gone.
    publishSessionChange();
    report("signed-out");
    return { ok: true };
  }, [report]);

  if (failed) {
    return (
      <main className="page-fallback">
        <p className="notice notice-danger" role="alert">
          Couldn&apos;t load your session. Nothing was changed.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setFailed(false);
              void refresh();
            }}
          >
            Retry
          </button>
        </p>
      </main>
    );
  }

  if (!me?.user) {
    // Shown only when the server could not say who this is.
    return (
      <main className="page-fallback">
        {signedOut ? null : (
          <p className="muted" role="status">
            Loading…
          </p>
        )}
      </main>
    );
  }

  return (
    <AuthContext.Provider
      value={{
        user: me.user,
        role: me.role,
        isAdmin: me.role === "admin",
        session: me.session,
        signOut,
        refresh,
      }}
    >
      {stale ? (
        <p className="stale-banner" role="status">
          <span>
            Session info couldn&apos;t be refreshed, showing the last known
            state.
          </span>
          <button
            type="button"
            className="link-button"
            onClick={() => void refresh()}
          >
            Retry
          </button>
        </p>
      ) : null}
      {/* The subtree below is keyed by identity: an account replacement
          (any role) or a role change REMOUNTS every user-scoped surface
          in the same render that commits the new identity. Lists,
          selections, open details, dialogs, show-once secrets, and
          errors are discarded synchronously — never diffed across
          accounts — and each surface reloads only for the new identity;
          unmount cleanup aborts the prior identity's in-flight loads so
          a slow stale response cannot repopulate anything. */}
      <Fragment key={`${me.user.id}:${me.role}`}>{children}</Fragment>
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth requires an AuthProvider");
  return value;
}
