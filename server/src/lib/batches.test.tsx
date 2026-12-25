import { describe, expect, test } from "vitest";

import { makeFile } from "@/testing/fake-server";
import { dayLabel, recentTimeLabel, timeLabel, toBatches } from "./batches";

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

  describe("a few files a day for the same tag", () => {
    const on = (day: string, tag = "web", time = "10:00") =>
      at(`2026-12-${day}T${time}:00.000Z`, tag ? [tag] : []);

    test("go together, except for today's", () => {
      expect(
        titles([on("24"), on("23"), on("22"), on("22", "app"), on("21")]),
      ).toEqual([
        "web|Today|1",
        "web|Tuesday to yesterday|2",
        "app|Tuesday|1",
        "web|Monday|1",
      ]);
      expect(titles([on("22"), on("21"), on("20")])).toEqual([
        "web|Sunday to Tuesday|3",
      ]);
      expect(titles([on("17"), on("16"), on("15")])).toEqual([
        "web|December 15 to 17|3",
      ]);
      expect(titles([on("18"), on("17")])).toEqual([
        "web|December 17 to Friday|2",
      ]);
      expect(
        titles([
          at("2026-12-01T10:00:00.000Z", ["web"]),
          at("2026-11-30T10:00:00.000Z", ["web"]),
        ]),
      ).toEqual(["web|November 30 to December 1|2"]);
      expect(
        titles([
          at("2025-12-31T10:00:00.000Z", ["web"]),
          at("2025-12-30T10:00:00.000Z", ["web"]),
        ]),
      ).toEqual(["web|December 30, 2025 to December 31, 2025|2"]);
    });

    test("say that their times are of more than one day", () => {
      const spans = (...files: ReturnType<typeof at>[]) =>
        toBatches(files, now, { byTag: true }).map((batch) => batch.spans);
      expect(spans(on("23"), on("22"))).toEqual([true]);
      expect(spans(on("24"), on("23"))).toEqual([false, false]);
    });

    test("stay apart without a tag, days apart, or when there are many", () => {
      expect(titles([on("23", ""), on("22", "")])).toHaveLength(2);
      expect(titles([on("23"), on("20")])).toHaveLength(2);
      const many = (day: string, count: number) =>
        Array.from({ length: count }, (_, index) =>
          at(`2026-12-${day}T10:00:0${index}.000Z`, ["web"]),
        );
      expect(titles([...many("23", 4), ...many("22", 4)])).toHaveLength(1);
      expect(titles([...many("23", 5), ...many("22", 4)])).toHaveLength(2);
    });

    test("inside the tag itself, every day has its own title", () => {
      expect(titles([on("23"), on("22")], false)).toHaveLength(2);
    });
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

  test("a batch also has its files folded into what they show", () => {
    const picture = (name: string, tags: string[]) =>
      makeFile(name, {
        mime_type: "image/png",
        created_at: "2026-12-24T11:00:00.000Z",
        tags,
      });
    const batches = toBatches(
      [
        picture("home-after.png", ["web"]),
        picture("home-before.png", ["web"]),
        picture("home-before.png", ["app"]),
      ],
      now,
      { byTag: true },
    );
    expect(
      batches.map(({ tag, files, sets }) => [tag, files.length, sets.length]),
    ).toEqual([
      ["web", 2, 1],
      ["app", 1, 1],
    ]);
  });
});
