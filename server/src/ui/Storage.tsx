"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { apiFetch } from "@/lib/api";
import { formatSize } from "@/lib/format";
import { tagsApiPath } from "@/lib/library-query";
import { useResponseCache } from "@/lib/response-cache";
import type { LibrarySummary } from "@/lib/types";
import { PageHead } from "./ConsoleShell";
import { Loading, LoadFailed, StaleToast, useAnswer } from "./SettingsParts";

export interface SystemSnapshot {
  version: string;
  node: string;
  uptime_seconds: number;
  storage: {
    volume_total_bytes: number;
    volume_used_bytes: number;
    free_bytes: number;
    object_bytes: number;
    object_count: number;
    public_count: number;
    protected_count: number;
    private_count: number;
    temp_part_count: number;
  };
  database: { db_bytes: number | null };
  transfers: Array<{
    direction: "upload" | "download";
    name: string;
    bytes: number;
    total_bytes: number | null;
    started_at: string;
  }>;
  config: {
    max_upload_bytes: number;
    min_free_bytes: number;
    public_url: string;
  };
}

const SYSTEM_PATH = "/api/system";
const REFRESH_MS = 5_000;
const TRANSFER_REFRESH_MS = 1_000;

/**
 * The server's numbers, kept current while the tab is being looked at. The
 * next request is only planned once the last one has ended.
 */
function useSystem() {
  const cache = useResponseCache();
  const [info, setInfo] = useState(() => {
    const known = cache.get<SystemSnapshot>(SYSTEM_PATH);
    // A transfer seen a while ago has moved on or ended.
    return known && !cache.isFresh(SYSTEM_PATH)
      ? { ...known, transfers: [] }
      : known;
  });
  const [failed, setFailed] = useState(false);
  const refreshRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let moving =
      (cache.get<SystemSnapshot>(SYSTEM_PATH)?.transfers.length ?? 0) > 0;

    const plan = () => {
      clearTimeout(timer);
      if (controller.signal.aborted || document.visibilityState === "hidden")
        return;
      timer = setTimeout(
        () => void refresh(),
        moving ? TRANSFER_REFRESH_MS : REFRESH_MS,
      );
    };
    const refresh = async () => {
      if (running) return;
      running = true;
      clearTimeout(timer);
      try {
        const next = await apiFetch<SystemSnapshot>(SYSTEM_PATH, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        cache.set(SYSTEM_PATH, next);
        moving = next.transfers.length > 0;
        setInfo(next);
        setFailed(false);
      } catch {
        if (controller.signal.aborted) return;
        moving = false;
        setFailed(true);
      } finally {
        running = false;
        plan();
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") clearTimeout(timer);
      else void refresh();
    };

    refreshRef.current = () => void refresh();
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (cache.isFresh(SYSTEM_PATH)) plan();
    else void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [cache]);

  return { info, failed, refresh: () => refreshRef.current() };
}

/** One decimal below 100, so a column of sizes lines up. */
function evenSize(bytes: number): string {
  const [value, unit] = formatSize(bytes).split(" ") as [string, string];
  return unit === "B" || Number(value) >= 100
    ? `${value} ${unit}`
    : `${Number(value).toFixed(1)} ${unit}`;
}

/** 12.7 of 18.7 MB */
function progressText(bytes: number, total: number | null): string {
  if (!total) return evenSize(bytes);
  const [done, doneUnit] = evenSize(bytes).split(" ") as [string, string];
  const whole = evenSize(total);
  return whole.endsWith(` ${doneUnit}`)
    ? `${done} of ${whole}`
    : `${done} ${doneUnit} of ${whole}`;
}

function uptime(seconds: number): string {
  const [amount, unit] =
    seconds >= 86_400
      ? [seconds / 86_400, "day"]
      : seconds >= 3_600
        ? [seconds / 3_600, "hour"]
        : [Math.max(60, seconds) / 60, "minute"];
  const whole = Math.floor(amount);
  return `${whole} ${unit}${whole === 1 ? "" : "s"}`;
}

const FIRST_ROWS = 5;

function BarList({
  title,
  rows,
}: {
  title: string;
  rows: Array<{
    key: string;
    name: string;
    /** Part of the full width. Null while the end is not known. */
    share: number | null;
    value: string;
    track?: boolean;
  }>;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, FIRST_ROWS);
  return (
    <section className="bars" aria-label={title}>
      <h2>{title}</h2>
      <ul>
        {shown.map((row) => (
          <li key={row.key} className="bar-row">
            <span className="bar-name" title={row.name}>
              {row.name}
            </span>
            <span className="bar" data-track={row.track} aria-hidden="true">
              <span
                className="bar-fill"
                data-unknown={row.share === null}
                style={
                  row.share === null
                    ? undefined
                    : { width: `${Math.min(100, row.share * 100)}%` }
                }
              />
            </span>
            <span className="bar-value">{row.value}</span>
          </li>
        ))}
      </ul>
      {rows.length > FIRST_ROWS ? (
        <button
          type="button"
          className="link-button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : "Show all"}
        </button>
      ) : null}
    </section>
  );
}

function SpaceWarning({ free, floor }: { free: number; floor: number }) {
  if (floor <= 0 || free >= floor * 2) return null;
  return (
    <p className="warning" role="status">
      {free < floor
        ? `Less than ${formatSize(floor)} is free. New uploads are refused.`
        : `Space is running low. New uploads are refused below ${formatSize(floor)}.`}
    </p>
  );
}

export function Storage() {
  const { info, failed, refresh } = useSystem();
  const files = useAnswer<LibrarySummary>(tagsApiPath(false));

  // The totals only move when files do, so that is when they are asked again.
  const { reload } = files;
  const stored = info
    ? `${info.storage.object_count}:${info.storage.object_bytes}`
    : null;
  const lastStored = useRef(stored);
  useEffect(() => {
    if (lastStored.current !== null && lastStored.current !== stored)
      void reload();
    lastStored.current = stored;
  }, [stored, reload]);

  const tags = useMemo(() => {
    if (!files.data) return [];
    const { tags: named, untagged } = files.data;
    const rows = named.map(({ name, bytes }) => ({
      key: `tag:${name}`,
      name,
      bytes,
    }));
    if (untagged)
      rows.push({ key: "untagged", name: "Untagged", bytes: untagged.bytes });
    rows.sort((a, b) => b.bytes - a.bytes);
    const largest = rows[0]?.bytes ?? 0;
    return rows.map(({ key, name, bytes }) => ({
      key,
      name,
      share: largest > 0 ? bytes / largest : 0,
      value: evenSize(bytes),
    }));
  }, [files.data]);

  if (!info)
    return (
      <div className="page">
        <PageHead title="Storage" />
        {failed ? (
          <LoadFailed onRetry={refresh}>Couldn&apos;t load storage</LoadFailed>
        ) : (
          <Loading />
        )}
      </div>
    );

  const { storage, config } = info;
  const shareOf = (bytes: number) =>
    storage.volume_total_bytes > 0
      ? Math.min(1, bytes / storage.volume_total_bytes)
      : 0;
  const used = shareOf(storage.volume_used_bytes);
  const ours = Math.min(used, shareOf(storage.object_bytes));
  const facts = [
    [
      "Largest upload allowed",
      config.max_upload_bytes > 0
        ? formatSize(config.max_upload_bytes)
        : "No limit",
    ],
    // Less than this is not a reserve anyone set on purpose.
    ...(config.min_free_bytes >= 1024 ** 2
      ? [["Always kept free", formatSize(config.min_free_bytes)] as const]
      : []),
    [
      "Database",
      info.database.db_bytes === null
        ? "Remote"
        : formatSize(info.database.db_bytes),
    ],
    ["Version", `${info.version}, running for ${uptime(info.uptime_seconds)}`],
  ] as const;

  return (
    <div className="page storage">
      <PageHead title="Storage" />
      <section aria-label="Space">
        <p className="space">
          <span>
            <strong>{formatSize(storage.free_bytes)}</strong> free
          </span>
          <span className="space-used">
            {formatSize(storage.volume_total_bytes - storage.free_bytes)} of{" "}
            {formatSize(storage.volume_total_bytes)} used
          </span>
        </p>
        <div
          className="space-bar"
          role="img"
          aria-label={`${Math.round(used * 100)}% used`}
        >
          <span data-part="files" style={{ width: `${ours * 100}%` }} />
          <span
            data-part="other"
            style={{ width: `${(used - ours) * 100}%` }}
          />
        </div>
        <ul className="space-legend">
          <li data-part="files">Files here</li>
          <li data-part="other">Everything else on the server</li>
        </ul>
        <SpaceWarning free={storage.free_bytes} floor={config.min_free_bytes} />
      </section>

      {/* Old progress would look like a stuck transfer. */}
      {!failed && info.transfers.length > 0 ? (
        <BarList
          title="Transferring now"
          rows={info.transfers.map((transfer, index) => ({
            key: `${transfer.started_at}:${transfer.direction}:${transfer.name}:${index}`,
            name: transfer.name,
            share: transfer.total_bytes
              ? transfer.bytes / transfer.total_bytes
              : null,
            value: progressText(transfer.bytes, transfer.total_bytes),
            track: true,
          }))}
        />
      ) : null}

      {files.data ? (
        tags.length > 0 ? (
          <BarList
            title={`${formatSize(files.data.bytes)} of files, by tag`}
            rows={tags}
          />
        ) : null
      ) : files.error ? (
        <section aria-label="Files by tag">
          <p role="alert">
            Couldn&apos;t load files by tag.{" "}
            <button
              type="button"
              className="link-button"
              onClick={() => void files.reload()}
            >
              Retry
            </button>
          </p>
        </section>
      ) : null}

      {/* Sizes that arrive later would push this down under someone reading. */}
      {files.data || files.error ? (
        <section aria-label="Server">
          <h2>Server</h2>
          <dl className="fact-list">
            {facts.map(([label, value]) => (
              <div key={label} className="fact">
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      {failed ? (
        <StaleToast onRetry={refresh}>
          Couldn&apos;t refresh, showing the last known numbers.
        </StaleToast>
      ) : null}
    </div>
  );
}
