import { toSets, type FileSet } from "@/lib/sets";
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
  /** Whether that is more than one. */
  spans: boolean;
  files: FileMetadata[];
  /** The same files, with the ones that belong together in one. */
  sets: FileSet[];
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
// Days start on one of these in every time zone.
const QUARTER_MS = 15 * 60 * 1000;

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

/** Tuesday to yesterday, or December 15 to 17. */
function daysLabel(from: string, to: string, clock: Clock): string {
  const [first, last] = [dayLabel(from, clock), dayLabel(to, clock)];
  const month = /^\w+ (?=\d+$)/u;
  const same = month.exec(first)?.[0];
  if (same && last.startsWith(same) && month.test(last))
    return `${first} to ${last.slice(same.length)}`;
  return `${first} to ${last === "Yesterday" ? "yesterday" : last}`;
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
export function repeatsNames(named: Array<{ name: string }>): boolean {
  return new Set(named.map(({ name }) => name)).size < named.length;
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

const MOST_TOGETHER = 8;

/** A few files a day for the same tag read as one piece of work. What is from
 * today stays by itself. */
function isMoreOf(newer: Batch, older: Batch): boolean {
  const [last, next] = [newer.files.at(-1)!, older.files[0]!];
  return (
    next.tags.length > 0 &&
    newer.tag !== null &&
    newer.tag === older.tag &&
    newer.day !== "Today" &&
    newer.sets.length + older.sets.length <= MOST_TOGETHER &&
    Date.parse(last.created_at) - Date.parse(next.created_at) < 2 * DAY_MS
  );
}

/** Files uploaded for the same tag on the same day, newest first. */
export function toBatches(
  files: FileMetadata[],
  clock: Clock,
  { byTag }: { byTag: boolean },
): Batch[] {
  const batches = new Map<string, Batch>();
  // Neighbours share a day, and working one out is slow for thousands.
  let quarter = NaN;
  let day = 0;
  for (const file of files) {
    const at = Date.parse(file.created_at) || 0;
    if (Math.floor(at / QUARTER_MS) !== quarter) {
      quarter = Math.floor(at / QUARTER_MS);
      day = dayNumber(at, clock.timeZone);
    }
    const tag = byTag ? file.tags.join(", ") || "Untagged" : null;
    const key = `${day}|${tag?.toLocaleLowerCase("en-US") ?? ""}`;
    const batch = batches.get(key);
    if (batch) batch.files.push(file);
    else
      batches.set(key, {
        key,
        tag,
        day: dayLabel(file.created_at, clock, !byTag),
        spans: false,
        files: [file],
        sets: [],
      });
  }
  const list: Batch[] = [];
  for (const batch of batches.values()) {
    batch.sets = toSets(batch.files);
    const last = list.at(-1);
    if (last && isMoreOf(last, batch)) {
      last.day = daysLabel(
        batch.files[0]!.created_at,
        last.files[0]!.created_at,
        clock,
      );
      last.spans = true;
      last.files.push(...batch.files);
      last.sets.push(...batch.sets);
    } else list.push(batch);
  }
  return list;
}
