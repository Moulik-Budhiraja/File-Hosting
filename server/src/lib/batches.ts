import { kindOf } from "@/lib/library-query";
import type { FileMetadata } from "@/lib/types";

export interface Clock {
  now: number;
  timeZone: string;
}

export interface Batch {
  key: string;
  /** Tag the files share. Null inside a tag, where the day is the title. */
  tag: string | null;
  day: string;
  files: FileMetadata[];
  /** Mostly phone screenshots, which need taller, narrower tiles. */
  portrait: boolean;
}

const formats = new Map<string, Intl.DateTimeFormat>();

function format(
  timeZone: string,
  name: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${timeZone}|${name}`;
  let found = formats.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat("en-US", { ...options, timeZone });
    formats.set(key, found);
  }
  return found;
}

/** Calendar day as a sortable number, such as 20261224. */
function dayNumber(at: number, timeZone: string): number {
  const parts = format(timeZone, "day", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: string) =>
    Number(parts.find((entry) => entry.type === type)?.value ?? 0);
  return part("year") * 10_000 + part("month") * 100 + part("day");
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Midnights between a moment and now, whatever the clocks did that day. */
function daysAgo(at: number, { now, timeZone }: Clock): number {
  const midnight = (day: number) =>
    Date.UTC(
      Math.floor(day / 10_000),
      (Math.floor(day / 100) % 100) - 1,
      day % 100,
    );
  return (
    (midnight(dayNumber(now, timeZone)) - midnight(dayNumber(at, timeZone))) /
    DAY_MS
  );
}

/** Today, Tuesday or December 16. As a title a date also gets its weekday. */
export function dayLabel(iso: string, clock: Clock, title = false): string {
  const { now, timeZone } = clock;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const day = dayNumber(at, timeZone);
  const age = daysAgo(at, clock);
  if (age === 0) return "Today";
  if (age === 1) return "Yesterday";
  if (age > 1 && age < 7)
    return format(timeZone, "weekday", { weekday: "long" }).format(at);
  const sameYear =
    Math.floor(day / 10_000) === Math.floor(dayNumber(now, timeZone) / 10_000);
  return format(timeZone, `date-${sameYear}-${title}`, {
    ...(sameYear ? {} : { year: "numeric" }),
    ...(sameYear && title ? { weekday: "long" } : {}),
    month: "long",
    day: "numeric",
  }).format(at);
}

/** Written the same by every browser and the server, which each join a date
 *  and a time in their own way and would then disagree about the page. */
function clockTime(at: number, timeZone: string): string {
  if (Number.isNaN(at)) return "";
  return format(timeZone, "clock", { hour: "numeric", minute: "2-digit" })
    .format(at)
    .replace(/\s/gu, " ");
}

export function timeLabel(iso: string, { now, timeZone }: Clock): string {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const sameYear =
    Math.floor(dayNumber(at, timeZone) / 10_000) ===
    Math.floor(dayNumber(now, timeZone) / 10_000);
  const day = format(timeZone, sameYear ? "short" : "short-year", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(at);
  return `${day}, ${clockTime(at, timeZone)}`;
}

/** The time alone, for under a title that says the day. */
export function hourLabel(iso: string, { timeZone }: Clock): string {
  return clockTime(Date.parse(iso), timeZone);
}

/** Whether some of these share a name, so only their time tells them apart. */
export function repeatsNames(files: FileMetadata[]): boolean {
  return new Set(files.map((file) => file.name)).size < files.length;
}

/** The time with a day name for the past week, for a column of dates. */
export function recentTimeLabel(iso: string, clock: Clock): string {
  const { timeZone } = clock;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "";
  const age = daysAgo(at, clock);
  if (age < 0 || age > 6) return timeLabel(iso, clock);
  const day =
    age === 0
      ? "Today"
      : format(timeZone, "short-weekday", { weekday: "short" }).format(at);
  return `${day}, ${clockTime(at, timeZone)}`;
}

function isPortrait(file: FileMetadata): boolean {
  return (
    kindOf(file.mime_type) !== "other" &&
    !!file.stored_image &&
    file.stored_image.height > file.stored_image.width * 1.2
  );
}

/** Files uploaded for the same tag on the same day, newest first. */
export function toBatches(
  files: FileMetadata[],
  clock: Clock,
  { byTag }: { byTag: boolean },
): Batch[] {
  const batches = new Map<string, Batch>();
  for (const file of files) {
    const day = dayNumber(Date.parse(file.created_at) || 0, clock.timeZone);
    const tag = byTag ? file.tags.join(", ") || "Untagged" : null;
    const key = `${day}|${tag?.toLocaleLowerCase("en-US") ?? ""}`;
    const batch = batches.get(key);
    if (batch) batch.files.push(file);
    else
      batches.set(key, {
        key,
        tag,
        day: dayLabel(file.created_at, clock, !byTag),
        files: [file],
        portrait: false,
      });
  }
  const list = [...batches.values()];
  for (const batch of list)
    batch.portrait =
      batch.files.filter(isPortrait).length > batch.files.length / 2;
  return list;
}

// Grid measurements. globals.css repeats the same steps as container queries,
// so the page the server sends already has the right number of columns.
export function columnsFor(width: number): number {
  // Two on a phone: three leave no room for the names screenshots have.
  if (width < 560) return 2;
  return Math.max(3, Math.floor((width + 20) / 210));
}

export function portraitColumnsFor(width: number): number {
  if (width < 560) return 3;
  return Math.max(3, Math.floor((width + 20) / 165));
}

/** Landscape columns a batch takes up, so small batches share a row. */
export function spanFor(batch: Batch, columns: number): number {
  const wanted = batch.portrait
    ? Math.ceil((batch.files.length * 165) / 230)
    : batch.files.length;
  return Math.min(Math.max(1, wanted), columns);
}
