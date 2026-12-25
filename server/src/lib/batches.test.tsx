import { describe, expect, test } from "vitest";

import { makeFile } from "@/testing/fake-server";
import {
  columnsFor,
  dayLabel,
  portraitColumnsFor,
  recentTimeLabel,
  spanFor,
  timeLabel,
  toBatches,
} from "./batches";

const clock = (now: string, timeZone = "UTC") => ({
  now: Date.parse(now),
  timeZone,
});

describe("day names", () => {
  test("midnight belongs to the reader's own time zone", () => {
    const uploaded = "2026-12-24T04:30:00.000Z";
    const now = "2026-12-24T12:00:00.000Z";
    // Half past eleven the evening before in New York, afternoon in Tokyo.
    expect(dayLabel(uploaded, clock(now, "America/New_York"))).toBe(
      "Yesterday",
    );
    expect(dayLabel(uploaded, clock(now, "UTC"))).toBe("Today");
    expect(dayLabel(uploaded, clock(now, "Asia/Tokyo"))).toBe("Today");
  });

  test("one second either side of midnight is another day", () => {
    const now = clock("2026-12-24T12:00:00.000Z");
    expect(dayLabel("2026-12-24T00:00:00.000Z", now)).toBe("Today");
    expect(dayLabel("2026-12-23T23:59:59.000Z", now)).toBe("Yesterday");
    expect(dayLabel("2026-12-22T23:59:59.000Z", now)).toBe("Tuesday");
  });

  test("the year appears once it is another year, where the reader is", () => {
    const uploaded = "2025-12-31T23:30:00.000Z";
    const now = "2026-02-01T12:00:00.000Z";
    expect(dayLabel(uploaded, clock(now, "UTC"))).toBe("December 31, 2025");
    // Already the first of January in Tokyo.
    expect(dayLabel(uploaded, clock(now, "Asia/Tokyo"))).toBe("January 1");
    expect(timeLabel(uploaded, clock(now, "UTC"))).toBe(
      "Dec 31, 2025, 11:30 PM",
    );
    expect(timeLabel(uploaded, clock(now, "Asia/Tokyo"))).toBe(
      "Jan 1, 8:30 AM",
    );
  });

  test("the last day of the year is still yesterday on the first", () => {
    const now = clock("2026-01-01T00:10:00.000Z");
    expect(dayLabel("2025-12-31T23:50:00.000Z", now)).toBe("Yesterday");
    expect(dayLabel("2025-12-30T23:50:00.000Z", now)).toBe("Tuesday");
  });

  test("a day the clocks change is still one day", () => {
    const zone = "America/New_York";
    // Clocks went forward on Sunday the 8th, which had only 23 hours.
    const monday = clock("2026-03-09T04:30:00.000Z", zone);
    expect(dayLabel("2026-03-08T16:00:00.000Z", monday)).toBe("Yesterday");
    expect(dayLabel("2026-03-07T16:00:00.000Z", monday)).toBe("Saturday");
    // Clocks went back on Sunday the 1st, which had 25.
    const sunday = clock("2026-11-02T04:30:00.000Z", zone);
    expect(dayLabel("2026-10-31T16:00:00.000Z", sunday)).toBe("Yesterday");
  });

  test("files from one day get one name, however late it is", () => {
    const now = clock("2026-12-24T12:00:00.000Z");
    const early = dayLabel("2026-12-18T09:00:00.000Z", now);
    const late = dayLabel("2026-12-18T21:00:00.000Z", now);
    expect(early).toBe(late);
    expect(dayLabel("2026-12-17T21:00:00.000Z", now)).toBe("December 17");
  });

  test("a weekday name is never used for a day in the future or a week ago", () => {
    const now = clock("2026-12-24T12:00:00.000Z");
    expect(dayLabel("2026-12-26T12:00:00.000Z", now)).toBe("December 26");
    expect(dayLabel("2026-12-17T12:00:01.000Z", now)).toBe("December 17");
  });

  test("the list names recent days and dates the rest", () => {
    const now = clock("2026-12-24T12:00:00.000Z", "America/New_York");
    expect(recentTimeLabel("2026-12-24T11:05:00.000Z", now)).toBe(
      "Today, 6:05 AM",
    );
    expect(recentTimeLabel("2026-12-24T04:59:00.000Z", now)).toBe(
      "Wed, 11:59 PM",
    );
    expect(recentTimeLabel("2026-11-01T12:00:00.000Z", now)).toBe(
      "Nov 1, 7:00 AM",
    );
  });

  test("a broken date is left blank instead of breaking the page", () => {
    const now = clock("2026-12-24T12:00:00.000Z");
    expect(dayLabel("not a date", now)).toBe("");
    expect(timeLabel("not a date", now)).toBe("");
    expect(recentTimeLabel("not a date", now)).toBe("");
  });
});

describe("batches", () => {
  const now = clock("2026-12-24T12:00:00.000Z");
  const at = (created_at: string, tags: string[] = []) =>
    makeFile(`${tags.join()}@${created_at}`, { created_at, tags });
  const titles = (files: ReturnType<typeof at>[], byTag = true) =>
    toBatches(files, now, { byTag }).map(
      (batch) => `${batch.tag ?? ""}|${batch.day}|${batch.files.length}`,
    );

  test("files with the same tags on the same day go together, newest first", () => {
    expect(
      titles([
        at("2026-12-24T11:00:00.000Z", ["web"]),
        at("2026-12-24T10:00:00.000Z"),
        at("2026-12-24T09:00:00.000Z", ["Web"]),
        at("2026-12-23T09:00:00.000Z", ["web"]),
        at("2026-12-23T08:00:00.000Z", ["app", "web"]),
      ]),
    ).toEqual([
      "web|Today|2",
      "Untagged|Today|1",
      "web|Yesterday|1",
      "app, web|Yesterday|1",
    ]);
  });

  test("inside a tag, files are split by day alone", () => {
    expect(
      titles(
        [
          at("2026-12-24T11:00:00.000Z", ["web"]),
          at("2026-12-24T09:00:00.000Z", ["app", "web"]),
          at("2026-12-23T09:00:00.000Z", ["web"]),
        ],
        false,
      ),
    ).toEqual(["|Today|2", "|Yesterday|1"]);
  });

  test("the same evening is one day or two, depending on where you are", () => {
    const files = [
      at("2026-12-24T06:00:00.000Z"),
      at("2026-12-24T04:00:00.000Z"),
    ];
    const split = (timeZone: string) =>
      toBatches(files, { ...now, timeZone }, { byTag: true }).length;
    expect(split("UTC")).toBe(1);
    expect(split("America/New_York")).toBe(2);
  });

  test("mostly tall pictures get tall tiles", () => {
    const picture = (width: number, height: number) =>
      makeFile("p.png", {
        mime_type: "image/png",
        created_at: "2026-12-24T11:00:00.000Z",
        stored_image: { width, height },
      });
    const [tall] = toBatches(
      [picture(400, 900), picture(400, 900), picture(900, 400)],
      now,
      { byTag: true },
    );
    expect(tall!.portrait).toBe(true);
    const [wide] = toBatches([picture(400, 900), picture(900, 400)], now, {
      byTag: true,
    });
    expect(wide!.portrait).toBe(false);
  });

  test("a batch never asks for more columns than there are", () => {
    for (const width of [320, 559, 560, 900, 1440, 2560]) {
      const columns = columnsFor(width);
      expect(columns).toBeGreaterThanOrEqual(width < 560 ? 2 : 3);
      expect(portraitColumnsFor(width)).toBeGreaterThanOrEqual(columns);
      for (const length of [1, 2, 7, 200]) {
        const [batch] = toBatches(
          Array.from({ length }, () => at("2026-12-24T11:00:00.000Z")),
          now,
          { byTag: true },
        );
        const span = spanFor(batch!, columns);
        expect(span).toBeGreaterThanOrEqual(1);
        expect(span).toBeLessThanOrEqual(columns);
      }
    }
  });
});
