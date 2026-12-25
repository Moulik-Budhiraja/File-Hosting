"use client";

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { apiFetch } from "@/lib/api";
import { dayLabel, timeLabel } from "@/lib/batches";
import { ClockContext } from "@/lib/clock-context";
import { currentHref, navigate, splitHref } from "@/lib/location";
import { useResponseCache } from "@/lib/response-cache";
import { useLatest } from "@/lib/use-latest";

import { Icon } from "./icons";

/* ----------------------------------------------------------------- answers */

interface AnswerState<T> {
  path: string;
  data: T | undefined;
  error: unknown;
}

export interface Answer<T> {
  data: T | undefined;
  /** Set while the newest request failed. Data then holds the last answer. */
  error: unknown;
  /** False while another path's answer stands in for this one's. */
  settled: boolean;
  reload: () => Promise<void>;
  /** Shows a change at once, before the server is asked again. */
  update: (change: (data: T) => T) => void;
}

/** The answer to a request: from memory first, then refreshed behind it. */
export function useAnswer<T>(path: string): Answer<T> {
  const cache = useResponseCache();
  const { begin } = useLatest();
  const [state, setState] = useState<AnswerState<T>>(() => ({
    path,
    data: cache.get<T>(path),
    error: null,
  }));

  const reload = useCallback(async () => {
    const ticket = begin();
    try {
      const data = await apiFetch<T>(path, { signal: ticket.signal });
      if (!ticket.current()) return;
      cache.set(path, data);
      setState({ path, data, error: null });
    } catch (error) {
      if (!ticket.current()) return;
      setState((last) => ({
        path,
        data: last.path === path ? last.data : cache.get<T>(path),
        error,
      }));
    }
  }, [begin, cache, path]);

  useEffect(() => {
    if (!cache.isFresh(path)) {
      void reload();
      return;
    }
    begin();
    setState((last) =>
      last.path === path
        ? last
        : { path, data: cache.get<T>(path), error: null },
    );
  }, [begin, cache, path, reload]);

  const update = useCallback(
    (change: (data: T) => T) => {
      const known = cache.get<T>(path);
      if (known !== undefined) cache.set(path, change(known));
      setState((last) =>
        last.data === undefined ? last : { ...last, data: change(last.data) },
      );
    },
    [cache, path],
  );

  const known = state.path === path ? undefined : cache.get<T>(path);
  return {
    data: known ?? state.data,
    error: state.path === path ? state.error : null,
    settled: state.path === path || known !== undefined,
    reload,
    update,
  };
}

/* --------------------------------------------------------------------- URL */

/** Changes parts of the query and leaves the rest alone. Empty removes. */
export function replaceParams(changes: Record<string, string | null>): void {
  const { path, params } = splitHref(currentHref());
  for (const [name, value] of Object.entries(changes)) {
    if (value) params.set(name, value);
    else params.delete(name);
  }
  const search = params.toString();
  navigate(search ? `${path}?${search}` : path, { replace: true });
}

/** Search text that reaches the URL once typing pauses. */
export function useSearchText(
  query: string,
): [string, (value: string) => void] {
  const [text, setText] = useState(query);
  const writtenRef = useRef(query);

  // Only a query this box did not write replaces what is being typed.
  useEffect(() => {
    if (query === writtenRef.current) return;
    writtenRef.current = query;
    setText(query);
  }, [query]);

  useEffect(() => {
    const next = text.trim();
    if (next === writtenRef.current) return;
    const timer = setTimeout(() => {
      writtenRef.current = next;
      replaceParams({ q: next, cursor: null, prev: null });
    }, 300);
    return () => clearTimeout(timer);
  }, [text]);

  return [text, setText];
}

/* ------------------------------------------------------------------- dates */

const subscribeToNothing = () => () => undefined;

function clockTime(iso: string, timeZone: string): string {
  const at = Date.parse(iso);
  return Number.isNaN(at)
    ? ""
    : new Intl.DateTimeFormat("en-US", {
        hour: "numeric",
        minute: "2-digit",
        timeZone,
      }).format(at);
}

// Node and Chrome put different spaces before AM and PM, which would make the
// server's text differ from the browser's.
function plainSpaces(text: string): string {
  return text.replace(/\u202f/gu, " ");
}

/**
 * Date text in the reader's own time zone. Without a clock from above it is
 * empty in the first render, because the server would show its own zone.
 */
export function useDates() {
  const provided = useContext(ClockContext);
  const inBrowser = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
  return useMemo(() => {
    const clock =
      provided ??
      (inBrowser
        ? {
            now: Date.now(),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }
        : null);
    return {
      /** Today, Tuesday, December 15 */
      day: (iso: string): string => (clock ? dayLabel(iso, clock) : ""),
      /** Today, 7:00 AM within the last week, then December 15 */
      recent(iso: string): string {
        if (!clock) return "";
        const day = dayLabel(iso, clock);
        return day === "" || /\d/u.test(day)
          ? day
          : plainSpaces(`${day}, ${clockTime(iso, clock.timeZone)}`);
      },
      /** 2:10 AM */
      time: (iso: string): string =>
        clock ? plainSpaces(clockTime(iso, clock.timeZone)) : "",
      /** Dec 25, 2:10 AM */
      exact: (iso: string): string =>
        clock ? plainSpaces(timeLabel(iso, clock)) : "",
    };
  }, [provided, inBrowser]);
}

/* ---------------------------------------------------------------- controls */

export function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="search page-search">
      <Icon name="search" size={18} />
      <input
        ref={inputRef}
        type="search"
        className="input"
        placeholder="Search"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value ? (
        <button
          type="button"
          className="search-clear"
          aria-label="Clear"
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
        >
          <Icon name="close" size={16} />
        </button>
      ) : null}
    </div>
  );
}

export function Tabs<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="tabs page-tabs" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="tab steady"
          data-text={option.label}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Segments<T extends string>({
  className,
  label,
  options,
  value,
  disabled = false,
  onChange,
}: {
  className: string;
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div className={`segments ${className}`} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className="segment"
          aria-pressed={option.value === value}
          disabled={disabled}
          onClick={() => {
            if (option.value !== value) onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- messages */

/** Says a change went through, then leaves. */
export function useNotice(): [string | null, (text: string | null) => void] {
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3_500);
    return () => clearTimeout(timer);
  }, [notice]);
  return [notice, setNotice];
}

/** Floats over the page, so appearing never moves what is being read. */
export function StaleToast({
  children,
  onRetry,
}: {
  children: React.ReactNode;
  onRetry: () => void;
}) {
  return (
    <div className="toast toast-warning" role="status">
      <span>{children}</span>
      <button type="button" className="link-button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

export function LoadFailed({
  children,
  onRetry,
}: {
  children: React.ReactNode;
  onRetry: () => void;
}) {
  return (
    <div className="state" role="alert">
      <p>{children}</p>
      <button type="button" className="button" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

export function Loading() {
  return (
    <div className="state">
      <p className="muted loading" role="status">
        Loading…
      </p>
    </div>
  );
}
