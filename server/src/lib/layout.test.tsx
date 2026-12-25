import { describe, expect, test } from "vitest";

import { toBatches, type Batch } from "@/lib/batches";
import { makeFile } from "@/testing/fake-server";
import {
  breakRows,
  cardsBetween,
  countOf,
  filesFrom,
  measuresFor,
  partBetween,
  placeIn,
  setsIn,
  shapeOf,
  shelvesBetween,
  smallWidth,
  startsOf,
  toCss,
  toPlan,
  type Plan,
  type PlanOptions,
} from "./layout";

const clock = { now: Date.parse("2026-12-24T12:00:00Z"), timeZone: "UTC" };
const WIDTHS = [320, 366, 559, 560, 760, 899, 900, 1392, 1800, 2496, 3700];

/** The same library every time, with every shape of picture in it. */
function library(batches: number[]): Batch[] {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let at = clock.now;
  const files = batches.flatMap((count, tag) =>
    Array.from({ length: count }, (_, index) => {
      at -= 1000;
      const what = random();
      const shape = random();
      const width =
        shape < 0.6 ? 1600 : shape < 0.8 ? 390 : shape < 0.9 ? 5000 : 40;
      const height =
        shape < 0.6 ? 1000 : shape < 0.8 ? 844 : shape < 0.9 ? 300 : 4000;
      return makeFile(`${tag}-${index}${what < 0.85 ? ".png" : ".zip"}`, {
        tags: [`tag-${tag}`],
        created_at: new Date(at).toISOString(),
        size: Math.round(random() * 1e6),
        ...(what < 0.8
          ? { mime_type: "image/png", stored_image: { width, height } }
          : what < 0.85
            ? { mime_type: "image/png" }
            : {}),
      });
    }),
  );
  return toBatches(files, clock, { byTag: true });
}

const plan = (batches: Batch[], options: Partial<PlanOptions> = {}) =>
  toPlan(batches, {
    width: 1392,
    captions: false,
    opened: new Set(),
    lead: true,
    ...options,
  });

const many = library([9, 3, 1, 1, 2, 40, 5, 70, 1, 12, 2, 4, 1, 30, 200, 6]);

describe("rows of pictures", () => {
  test("every picture is in one row, in order, and rows come near the height asked for", () => {
    const shapes = many.flatMap((batch) => batch.sets.map(shapeOf));
    for (const width of WIDTHS) {
      const { gap, row } = measuresFor(width, false);
      const rows = breakRows(shapes, width, gap, row);
      expect(rows.reduce((all, each) => all + each, 0)).toBe(shapes.length);
      let at = 0;
      const heights = rows.map((length) => {
        const some = shapes.slice(at, (at += length));
        return (
          (width - gap * (length - 1)) /
          some.reduce((all, shape) => all + shape, 0)
        );
      });
      const middle = [...heights].sort((a, b) => a - b)[heights.length >> 1]!;
      expect(middle, `${width}`).toBeGreaterThan(row * 0.7);
      expect(middle, `${width}`).toBeLessThan(row * 1.35);
    }
  });

  test("nothing and one picture are fine too", () => {
    expect(breakRows([], 1000, 8, 200)).toEqual([]);
    expect(breakRows([1.6], 1000, 8, 200)).toEqual([1]);
  });
});

test("the server and every browser arrange the same pictures the same way", () => {
  // Alike in shape, so many arrangements are equally good.
  const alike = [3, 5, 7, 8, 11, 14].map((count) =>
    toBatches(
      Array.from({ length: count }, (_, index) =>
        makeFile(`${index}.png`, {
          mime_type: "image/png",
          tags: [`${count}`],
          created_at: new Date(clock.now - index * 1000).toISOString(),
          stored_image: {
            width: index % 4 === 3 ? 1100 : 1760,
            height: index % 4 === 3 ? 794 : 1168,
          },
        }),
      ),
      clock,
      { byTag: true },
    ),
  );
  const arranged = () =>
    alike.flatMap((batches) =>
      Array.from({ length: 80 }, (_, step) =>
        plan(batches, { width: 320 + step * 23 }).shelves.map((shelf) =>
          shelf.batches.map(({ lead, rows }) => [
            lead?.columns.map(({ tiles }) => tiles.length),
            rows.map(({ tiles }) => tiles.length),
          ]),
        ),
      ),
    );
  const here = arranged();
  const { log } = Math;
  try {
    // Off by the last digit, up for some numbers and down for others.
    Math.log = (value) =>
      log(value) * (1 + ((Math.trunc(value * 1e6) % 3) - 1) * Number.EPSILON);
    expect(arranged()).toEqual(here);
  } finally {
    Math.log = log;
  }
});

/** Only files without a picture, a few for each tag. */
const papers = library([3, 1, 1, 1, 2, 1, 1, 1, 1, 1, 2, 1, 1]).map(
  (batch) => ({
    ...batch,
    sets: batch.sets.map((set) => ({
      ...set,
      files: set.files.map((file) => ({
        ...file,
        mime_type: "application/zip",
        stored_image: null,
      })),
    })),
  }),
);

describe.each(
  WIDTHS.flatMap((width) => [
    { width, what: "pictures", batches: many },
    { width, what: "papers", batches: papers },
  ]),
)("a page of $what $width wide", ({ width, batches: all }) => {
  const { gap, aside, below, head } = measuresFor(width, false);
  const laid = plan(all, { width });

  test("shows every batch once, in order", () => {
    expect(
      laid.shelves.flatMap(({ batches }) =>
        batches.map(({ batch }) => batch.key),
      ),
    ).toEqual(all.map((batch) => batch.key));
  });

  test("leaves out only what it counts", () => {
    for (const { batches } of laid.shelves)
      for (const { batch, lead, rows, cards, hidden } of batches) {
        const shown = [
          ...(lead ? [lead.big, ...lead.columns.flatMap((c) => c.tiles)] : []),
          ...rows.flatMap((row) => row.tiles),
          ...(cards?.sets ?? []),
        ];
        expect(new Set(shown).size).toBe(shown.length);
        expect(countOf(shown) + hidden).toBe(batch.files.length);
      }
  });

  test("never reaches past its edge", () => {
    for (const { batches } of laid.shelves) {
      if (batches[0]!.width) {
        const wide = batches.reduce((all, each) => all + each.width!.px, 0);
        expect(wide + aside * (batches.length - 1)).toBeLessThan(width + 1);
      }
      for (const { lead, rows, width: own } of batches) {
        const room = own ? own.px : width;
        for (const { tiles, height } of rows) {
          const wide = tiles.reduce(
            (all, set) => all + shapeOf(set) * height,
            gap * (tiles.length - 1),
          );
          expect(wide).toBeLessThan(room + 1);
        }
        if (!lead) continue;
        const wide = lead.columns.reduce(
          (all, column) =>
            all + gap + column.width.share * width + column.width.px,
          lead.height * shapeOf(lead.big),
        );
        expect(Math.abs(wide - width)).toBeLessThan(1);
        // Each column is as tall as the large picture beside it.
        for (const { tiles, width: part } of lead.columns) {
          const across = part.share * width + part.px;
          const tall = tiles.reduce(
            (all, set) => all + across / shapeOf(set),
            gap * (tiles.length - 1),
          );
          expect(Math.abs(tall - lead.height)).toBeLessThan(1);
        }
      }
    }
  });

  test("shelves follow each other without a gap or an overlap", () => {
    laid.shelves.forEach((shelf, at) => {
      const next = laid.shelves[at + 1];
      expect(shelf.height).toBeGreaterThan(head);
      expect(next?.top ?? laid.height + below).toBeCloseTo(
        shelf.top + shelf.height + below,
        5,
      );
    });
  });
});

describe("a large batch", () => {
  const large = library([120]);
  const [batch] = large;

  test("is cut short, opens, and is never cut inside its tag", () => {
    const shut = plan(large).shelves[0]!.batches[0]!;
    expect(shut.long).toBe(true);
    expect(shut.hidden).toBeGreaterThan(20);
    const open = plan(large, { opened: new Set([batch!.key]) });
    expect(open.shelves[0]!.batches[0]).toMatchObject({
      long: true,
      hidden: 0,
    });
    const inside = plan(large, { opened: null, lead: false });
    expect(inside.shelves[0]!.batches[0]).toMatchObject({
      long: false,
      hidden: 0,
    });
    expect(setsIn(inside)).toHaveLength(batch!.sets.length);
  });

  test("the last one that shows stands for the rest, so it can't be chosen", () => {
    const shut = plan(large);
    const shown = setsIn(shut).length;
    const { lead, rows, cards } = shut.shelves[0]!.batches[0]!;
    const drawn =
      (lead ? 1 + lead.columns.flatMap((column) => column.tiles).length : 0) +
      rows.flatMap((row) => row.tiles).length +
      (cards?.sets.length ?? 0);
    expect(shown).toBe(drawn - 1);
  });
});

test("small batches share a shelf where there is room, and none on a phone", () => {
  const small = library([1, 1, 1, 2]);
  const most = (width: number) =>
    Math.max(
      ...plan(small, { width, lead: false }).shelves.map(
        ({ batches }) => batches.length,
      ),
    );
  expect(most(1392)).toBeGreaterThan(1);
  expect(most(366)).toBe(1);
});

test("a few pictures are shown large, and all of each still fits a laptop", () => {
  const some = (count: number, width: number, height: number) =>
    toBatches(
      Array.from({ length: count }, (_, at) =>
        makeFile(`shot-${at}.png`, {
          mime_type: "image/png",
          stored_image: { width, height },
        }),
      ),
      clock,
      { byTag: false },
    );
  const heights = (count: number, width: number, height: number) =>
    plan(some(count, width, height), { lead: false, opened: null })
      .shelves.flatMap(({ batches }) => batches)
      .flatMap(({ rows }) => rows.map((row) => row.height));
  const [few, more, many] = [5, 12, 40].map((count) =>
    Math.max(...heights(count, 1600, 900)),
  );
  expect(few).toBeGreaterThan(more!);
  expect(more).toBeGreaterThan(many!);
  for (const count of [1, 2, 3, 5, 9])
    for (const height of heights(count, 1206, 2622))
      expect(height, `${count} phones`).toBeLessThan(680);
});

test("a small picture gets a small tile, and says how large it may be drawn", () => {
  const set = (width: number, height: number) =>
    toBatches(
      [
        makeFile("shot.png", {
          mime_type: "image/png",
          stored_image: { width, height },
        }),
      ],
      clock,
      { byTag: true },
    )[0]!.sets[0]!;
  expect([shapeOf(set(420, 120)), smallWidth(set(420, 120))]).toEqual([
    1.8, 420,
  ]);
  expect([shapeOf(set(3000, 600)), smallWidth(set(3000, 600))]).toEqual([
    2.4,
    null,
  ]);
  // An upright one is narrow as it is.
  expect(smallWidth(set(390, 844))).toBeNull();
});

test("names under the pictures make room for themselves", () => {
  const options = { lead: false, opened: null } as const;
  const without = plan(many, options);
  const named = plan(many, { ...options, captions: true });
  expect(named.height).toBeGreaterThan(without.height + 28 * 10);
});

test("an empty library has no height", () => {
  expect(plan([])).toEqual({ shelves: [], height: 0 });
});

describe("the part that is drawn", () => {
  const laid: Plan = plan(many);

  test("is everything between two heights, and nothing else", () => {
    for (let from = -500; from < laid.height + 900; from += 370) {
      const [start, end] = shelvesBetween(laid, from, from + 900);
      laid.shelves.forEach(({ top, height }, at) => {
        const seen = top + height >= from && top <= from + 900;
        expect(at >= start && at < end, `${from} ${at}`).toBe(seen);
      });
    }
  });
});

describe("inside one very large batch", () => {
  const [batch] = library([600]);
  const laid = plan([batch!], { lead: false, opened: null });
  const measures = measuresFor(1392, false);
  const { gap, head } = measures;
  const [shelf] = laid.shelves;
  const [placed] = shelf!.batches;
  const starts = startsOf(shelf!, placed!, measures);
  const heights = placed!.rows.map((row) => row.height);
  const end = shelf!.top + shelf!.height;

  test("only the rows near the screen are drawn, in a space of the same height", () => {
    const all =
      heights.reduce((sum, each) => sum + each, 0) + gap * (heights.length - 1);
    for (let from = -400; from < end + 400; from += 210) {
      const part = partBetween(starts.rows, heights, from, from + 900);
      const drawn = heights.slice(part.start, part.end);
      const parts = [
        ...(part.above > 0 ? [part.above] : []),
        ...drawn,
        ...(part.under > 0 ? [part.under] : []),
      ];
      const total =
        parts.reduce((sum, each) => sum + each, 0) + gap * (parts.length - 1);
      expect(total, `${from}`).toBeCloseTo(all, 4);
      starts.rows.forEach((top, row) => {
        const seen = top + heights[row]! >= from && top <= from + 900;
        expect(row >= part.start && row < part.end, `${from} ${row}`).toBe(
          seen,
        );
      });
    }
  });

  test("and so are its cards", () => {
    const cards = placed!.cards!;
    const lines = Math.ceil(cards.sets.length / cards.across);
    for (let from = -400; from < end + 900; from += 90) {
      const part = cardsBetween(cards, starts.cards, gap, from, from + 300);
      const drawn = Math.ceil((part.end - part.start) / cards.across);
      const own = drawn === 0 ? 0 : drawn * (64 + gap) - gap;
      expect(part.above + own + part.under, `${from}`).toBe(
        lines * (64 + gap) - gap,
      );
      cards.sets.forEach((_, at) => {
        const top = starts.cards + Math.floor(at / cards.across) * (64 + gap);
        if (top + 64 > from && top < from + 300)
          expect(at >= part.start && at < part.end, `${from} ${at}`).toBe(true);
      });
    }
  });

  test("the files from a height on are told with where they are", () => {
    const found = [...filesFrom(laid, measures, 3000)];
    for (const { id, top } of found.slice(0, 40)) {
      const set = batch!.sets.find(({ files }) =>
        files.some((file) => file.id === id),
      )!;
      expect(placeIn(laid, measures, set.key)!.top).toBe(top);
    }
    expect(found[0]!.top).toBeLessThanOrEqual(3000);
    expect(found[0]!.top).toBeGreaterThan(2000);
    const all = [...filesFrom(laid, measures, 0)].map(({ id }) => id);
    expect(new Set(all)).toEqual(new Set(batch!.files.map(({ id }) => id)));
  });

  test("a file is found in its own row, not at the top of the batch", () => {
    const row = placed!.rows[9]!;
    expect(placeIn(laid, measures, row.tiles[1]!.key)).toEqual({
      top: starts.rows[9],
      height: row.height,
    });
    const { sets, across } = placed!.cards!;
    expect(placeIn(laid, measures, sets[across]!.key)).toEqual({
      top: starts.cards + 64 + gap,
      height: 64,
    });
    const led = plan([batch!]);
    const { lead } = led.shelves[0]!.batches[0]!;
    expect(placeIn(led, measures, lead!.big.key)).toEqual({
      top: head,
      height: lead!.height,
    });
    expect(placeIn(laid, measures, "nothing")).toBeNull();
  });
});

test("a width becomes something the stylesheet can work out", () => {
  expect(toCss({ share: 0, px: 240.06 })).toBe("240.1px");
  expect(toCss({ share: 0.25, px: -3.5 })).toBe("calc(25.000% - 3.50px)");
  expect(toCss({ share: 0.25, px: 3.5 })).toBe("calc(25.000% + 3.50px)");
});
