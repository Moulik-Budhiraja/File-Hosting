import type { Batch } from "@/lib/batches";
import { kindOf } from "@/lib/library-query";
import { ratioOf, type FileSet } from "@/lib/sets";

// Whole pictures in rows that fill the width, each batch a clean rectangle.
// Which pictures share a row is worked out here for one width. How large they
// are is left to the stylesheet, as shares of the width there really is. So a
// page the server laid out for the last known width fits at any other, and
// nothing moves unless a row has to break elsewhere.

/** A width as part of what there is: this much of it, and this many pixels. */
export interface Span {
  share: number;
  px: number;
}

export interface Row {
  tiles: FileSet[];
  height: number;
  /** Set when these would get too large by filling the width. */
  most?: number;
}

/** One large picture with columns of small ones beside it. */
export interface Lead {
  big: FileSet;
  columns: Array<{ tiles: FileSet[]; width: Span }>;
  height: number;
}

/** Files there is nothing to see of, in small cards under the pictures. */
export interface Cards {
  sets: FileSet[];
  across: number;
}

export interface Placed {
  batch: Batch;
  width: Span | null;
  lead: Lead | null;
  rows: Row[];
  cards: Cards | null;
  /** Files past the last row or card that shows. */
  hidden: number;
  /** It would be cut short if it had not been opened. */
  long: boolean;
}

/** Batches side by side, or a single one as wide as the page. */
export interface Shelf {
  key: string;
  top: number;
  height: number;
  batches: Placed[];
}

export interface Plan {
  shelves: Shelf[];
  height: number;
}

export interface Measures {
  /** Between pictures. */
  gap: number;
  /** Between batches side by side. */
  aside: number;
  /** Between shelves. */
  below: number;
  /** A batch's title and the space under it. */
  head: number;
  /** A name under each picture, when a search shows them. */
  caption: number;
  /** How tall a row of ordinary wide pictures should be. */
  row: number;
}

const WIDE = 900;

export function measuresFor(width: number, captions: boolean): Measures {
  const phone = width < 560;
  const large = width >= 1800;
  return {
    gap: phone ? 6 : 8,
    aside: 32,
    below: phone ? 28 : large ? 44 : 36,
    head: 32,
    caption: captions ? 28 : 0,
    row: phone ? 135 : Math.min(260, Math.round(170 + width / 40)),
  };
}

/** With only a few pictures there is room to see more of each. */
function roomFor(batches: Batch[], captions: boolean): number {
  const count = sum(batches.map(({ sets }) => sets.filter(isSeen).length));
  if (captions || count > 14) return 1;
  return count > 6 ? 1.4 : 1.8;
}

/** For a video that has no still yet. */
const NO_PICTURE = 1.6;
const NARROWEST = 0.44;
const WIDEST = 2.4;

/** Wider pictures than this have enough to show for a large tile. */
const SMALL = 700;
const WIDEST_SMALL = 1.8;

const faceOf = (set: FileSet) =>
  set.after.light ?? set.after.dark ?? set.files[0]!;

/** The width of a picture that a tile must not blow up, or null. */
export function smallWidth(set: FileSet): number | null {
  const file = faceOf(set);
  const width = file.stored_image?.width;
  return width && width < SMALL && ratioOf(file)! > 1 ? width : null;
}

/** The shape a tile gets. Very long pictures are cut to something that fits. */
export function shapeOf(set: FileSet): number {
  const ratio = ratioOf(faceOf(set));
  if (ratio === null) return NO_PICTURE;
  const widest = smallWidth(set) === null ? WIDEST : WIDEST_SMALL;
  return Math.min(widest, Math.max(NARROWEST, ratio));
}

/** Whether there is, or soon will be, a picture to show for it. */
export function isSeen(set: FileSet): boolean {
  const [file] = set.files;
  return !!file!.stored_image || kindOf(file!.mime_type) !== "other";
}

const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);

// The server and each browser round the last digit of a logarithm or a power
// in their own way. Left to that, two arrangements that are equally good would
// come out one way in the page as it is sent and the other once it runs.
const TIE = 1e-9;

/** Tall pictures need more height to show as much. */
function rowFor(shapes: number[], row: number): number {
  if (shapes.length === 0) return row;
  const typical = sum(shapes) / shapes.length;
  return Math.round(row * (1.6 / typical) ** 0.45 * 100) / 100;
}

/** The height at which these fill the width exactly. */
function filling(shapes: number[], width: number, gap: number): number {
  return (width - gap * (shapes.length - 1)) / sum(shapes);
}

/**
 * Breaks a batch into rows that all fill the width, with heights as near to
 * the wanted one as can be. Returns how many go in each row.
 */
export function breakRows(
  shapes: number[],
  width: number,
  gap: number,
  wanted: number,
): number[] {
  const best: number[] = [0];
  const from: number[] = [0];
  for (let end = 1; end <= shapes.length; end += 1) {
    best[end] = Infinity;
    let total = 0;
    for (let start = end - 1; start >= 0; start -= 1) {
      total += shapes[start]!;
      const height = (width - gap * (end - start - 1)) / total;
      const off = Math.log(height / wanted);
      // Small is worse than large: these are here to be looked at.
      const cost = best[start]! + off * off * (off < 0 ? 1.6 : 1);
      if (cost < best[end]! - TIE) {
        best[end] = cost;
        from[end] = start;
      }
      if (height < wanted / 3) break;
    }
  }
  const rows: number[] = [];
  for (let end = shapes.length; end > 0; end = from[end]!)
    rows.unshift(end - from[end]!);
  return rows;
}

/** Bytes say how much there is to see. An empty window is a small file. */
function richest(sets: FileSet[]): FileSet | null {
  let best: FileSet | null = null;
  let most = 0;
  for (const set of sets) {
    const file = faceOf(set);
    const shape = ratioOf(file);
    if (!shape || shape < 1.2 || shape > 2.6) continue;
    const weight = file.mime_type.startsWith("image/") ? file.size : 0;
    if (!best || weight > most) {
      best = set;
      most = weight;
    }
  }
  return best;
}

/** Every way to stack some of these in up to four columns. */
function stacks(count: number): number[][] {
  const found: number[][] = [];
  const add = (depths: number[], left: number) => {
    if (depths.length > 0) found.push(depths);
    if (depths.length === 4) return;
    // Each column as deep as the one before it or deeper, so the pictures get
    // smaller from left to right.
    for (let deep = depths.at(-1) ?? 1; deep <= Math.min(3, left); deep += 1)
      add([...depths, deep], left - deep);
  };
  add([], count);
  return found;
}

function toLead(sets: FileSet[], width: number, gap: number): Lead | null {
  if (width < WIDE || sets.length < 3) return null;
  const big = richest(sets);
  if (!big) return null;
  const rest = sets.filter((set) => set !== big);
  const wanted = Math.min(440, Math.max(320, width * 0.29));
  let found: Lead | null = null;
  let least = 0.75;
  for (const depths of stacks(rest.length)) {
    const count = sum(depths);
    // One left over would make a poor row of its own.
    if (rest.length - count === 1) continue;
    let from = 0;
    const columns = depths.map((deep) => {
      const tiles = rest.slice(from, (from += deep));
      return {
        tiles,
        inset: gap * (deep - 1),
        // How much wider the column gets with each pixel of height.
        slope: 1 / sum(tiles.map((set) => 1 / shapeOf(set))),
      };
    });
    const slope = shapeOf(big) + sum(columns.map((column) => column.slope));
    const spare =
      sum(columns.map((column) => column.inset * column.slope)) -
      gap * columns.length;
    const height = (width + spare) / slope;
    const part = (shapeOf(big) * height) / width;
    const smallest = Math.min(
      ...columns.flatMap(({ tiles, inset, slope: each }) =>
        tiles.map((set) => ((height - inset) * each) / shapeOf(set)),
      ),
    );
    const cost =
      Math.log(height / wanted) ** 2 * 3 +
      Math.max(0, Math.abs(part - 0.5) - 0.1) ** 2 * 12 +
      (smallest < 120 ? 1 : 0) +
      (depths.every((deep) => deep === 1) ? 0.5 : 0) +
      (rest.length > count ? 0.04 : 0);
    if (cost >= least - TIE) continue;
    least = cost;
    found = {
      big,
      height,
      columns: columns.map(({ tiles, inset, slope: each }) => ({
        tiles,
        // Put back into a share of the width, for the stylesheet.
        width: {
          share: each / slope,
          px: (each / slope) * spare - inset * each,
        },
      })),
    };
  }
  return found;
}

export const countOf = (sets: FileSet[]) =>
  sum(sets.map((set) => set.files.length));

const NAME_ROOM = 200;
/** All of a row should fit on a laptop's screen. */
const TALLEST = 620;
const MAX_ROWS = 3;

const CARD = { width: 272, height: 64 };

function toCards(sets: FileSet[], width: number, gap: number): Cards | null {
  if (sets.length === 0) return null;
  const across = Math.max(1, Math.floor((width + gap) / (CARD.width + gap)));
  return { sets, across };
}

const stacked = (heights: number[], gap: number) =>
  sum(heights) + gap * Math.max(0, heights.length - 1);

function heightOf({ sets, across }: Cards, gap: number): number {
  const rows = Math.ceil(sets.length / across);
  return rows * CARD.height + (rows - 1) * gap;
}

export interface PlanOptions {
  width: number;
  captions: boolean;
  /** Show only the first rows of a large batch, unless its key is in here. */
  opened: ReadonlySet<string> | null;
  /** Give the first batch a large picture. */
  lead: boolean;
}

/** Places every batch. Quick enough to run again for each key of a search. */
export function toPlan(batches: Batch[], options: PlanOptions): Plan {
  const { width, captions, opened } = options;
  const measures = measuresFor(width, captions);
  const { gap, aside, below, head, caption } = measures;
  const usual = measures.row * roomFor(batches, captions);
  const shelves: Shelf[] = [];
  let top = 0;
  let open: Batch[] = [];

  const add = (height: number, placed: Placed[]) => {
    shelves.push({
      key: placed[0]!.batch.key,
      top,
      height: height + head,
      batches: placed,
    });
    top += height + head + below;
  };

  /** Puts the small batches gathered so far next to each other. */
  const settle = () => {
    if (open.length === 0) return;
    const seen = open.map((batch) => batch.sets.filter(isSeen));
    const shapes = seen.map((sets) => sets.map(shapeOf));
    const wanted = rowFor(shapes.flat(), usual);
    const room = width - aside * (open.length - 1);
    // A name needs more room than one narrow picture has, and so do cards.
    const least = open.map(leastOf);
    const fixed = new Set(
      shapes.flatMap((each, at) => (each.length === 0 ? [at] : [])),
    );
    let height = wanted;
    while (fixed.size < open.length) {
      const free = shapes.filter((_, at) => !fixed.has(at));
      const taken = sum([...fixed].map((at) => least[at]!));
      const inner = sum(free.map((each) => gap * (each.length - 1)));
      height = Math.min(
        wanted * 1.3,
        Math.max(wanted, TALLEST),
        (room - taken - inner) / sum(free.flat()),
      );
      const tight = shapes.findIndex(
        (each, at) =>
          !fixed.has(at) &&
          sum(each) * height + gap * (each.length - 1) < least[at]!,
      );
      if (tight === -1) break;
      fixed.add(tight);
    }
    const placed = open.map((batch, at): Placed => {
      const own = sum(shapes[at]!) * height + gap * (shapes[at]!.length - 1);
      const wide = Math.max(own, least[at]!);
      return {
        batch,
        width: { share: 0, px: wide },
        lead: null,
        rows:
          seen[at]!.length > 0
            ? [{ tiles: seen[at]!, height, ...(wide > own && { most: own }) }]
            : [],
        cards: toCards(
          batch.sets.filter((set) => !isSeen(set)),
          wide,
          gap,
        ),
        hidden: 0,
        long: false,
      };
    });
    add(
      Math.max(
        ...placed.map(({ rows, cards }) =>
          stacked(
            [
              ...(rows.length > 0 ? [height + caption] : []),
              ...(cards ? [heightOf(cards, gap)] : []),
            ],
            gap,
          ),
        ),
      ),
      placed,
    );
    open = [];
  };

  const cardsWidth = (count: number) => {
    const across = Math.min(count, 3);
    return across * CARD.width + (across - 1) * gap;
  };
  const leastOf = ({ sets }: Batch) => {
    const unseen = sets.filter((set) => !isSeen(set)).length;
    return Math.min(width, unseen > 0 ? cardsWidth(unseen) : NAME_ROOM);
  };
  const widthOf = ({ sets }: Batch, row: number) => {
    const seen = sets.filter(isSeen);
    return Math.max(
      NAME_ROOM,
      seen.length > 0
        ? sum(seen.map(shapeOf)) * row + gap * (seen.length - 1)
        : 0,
      seen.length < sets.length ? cardsWidth(sets.length - seen.length) : 0,
    );
  };

  batches.forEach((batch, position) => {
    const sets = batch.sets.filter(isSeen);
    const lead =
      options.lead && position === 0 ? toLead(sets, width, gap) : null;
    if (!lead && width >= 560) {
      const together = [...open, batch];
      const row = rowFor(
        together.flatMap((each) => each.sets.filter(isSeen).map(shapeOf)),
        usual,
      );
      const wide = (some: Batch[]) =>
        sum(some.map((each) => widthOf(each, row))) + aside * (some.length - 1);
      // Pictures can all get a little smaller to fit. Names and cards can't.
      const fits =
        wide(together) <= width * 1.12 &&
        sum(together.map(leastOf)) + aside * (together.length - 1) <= width;
      if (wide([batch]) < width * 0.8 && batch.sets.length <= 12) {
        if (open.length > 0 && !fits) settle();
        open.push(batch);
        return;
      }
    }
    settle();
    // Without room for columns beside it, the large picture is a row.
    const first =
      options.lead && position === 0 && !lead && width < WIDE && sets.length > 1
        ? richest(sets)
        : null;
    const used = new Set([
      ...(lead ? [lead.big] : []),
      ...(lead?.columns.flatMap((column) => column.tiles) ?? []),
      ...(first ? [first] : []),
    ]);
    const rest = used.size > 0 ? sets.filter((set) => !used.has(set)) : sets;
    const rows: Row[] = [];
    let hidden = 0;
    let long = false;
    if (rest.length > 0) {
      const shapes = rest.map(shapeOf);
      const wanted = rowFor(shapes, usual);
      const place = (count: number) => {
        rows.length = 0;
        let at = 0;
        for (const length of breakRows(
          shapes.slice(0, count),
          width,
          gap,
          wanted,
        )) {
          const some = shapes.slice(at, at + length);
          const full = filling(some, width, gap);
          const cap =
            width < 560
              ? wanted * 2.6
              : Math.min(wanted * 1.7, Math.max(wanted, TALLEST));
          rows.push({
            tiles: rest.slice(at, at + length),
            height: Math.min(full, cap),
            ...(full > cap && { most: sum(some) * cap + gap * (length - 1) }),
          });
          at += length;
        }
      };
      place(rest.length);
      const most = lead ? MAX_ROWS - 2 : MAX_ROWS;
      long = opened !== null && rows.length > most + 1;
      if (long && !opened!.has(batch.key)) {
        // As many as fill the rows that show, the last of them for the rest.
        let count = 0;
        for (
          let line = 0;
          count < rest.length && line < most * width;
          count += 1
        )
          line += shapes[count]! * wanted + gap;
        place(Math.max(2, count));
        while (rows.length > most) {
          count = rows
            .slice(0, most)
            .reduce((n, row) => n + row.tiles.length, 0);
          rows.length = most;
        }
        const shown = sum(rows.map((row) => row.tiles.length));
        hidden = countOf(rest.slice(shown));
      }
    }
    const cards = toCards(
      batch.sets.filter((set) => !isSeen(set)),
      width,
      gap,
    );
    if (cards && opened && cards.sets.length > cards.across * (MAX_ROWS + 1)) {
      long = true;
      if (!opened.has(batch.key)) {
        const shown = cards.across * MAX_ROWS;
        // The last picture stands for these as well, when there is one.
        if (hidden > 0) {
          hidden += countOf(cards.sets);
          cards.sets = [];
        } else {
          hidden = countOf(cards.sets.slice(shown));
          cards.sets = cards.sets.slice(0, shown);
        }
      }
    }
    if (first)
      rows.unshift({
        tiles: [first],
        height: filling([shapeOf(first)], width, gap),
      });
    const heights = [
      ...(lead ? [lead.height] : []),
      ...rows.map((row) => row.height + caption),
      ...(cards && cards.sets.length > 0 ? [heightOf(cards, gap)] : []),
    ];
    add(stacked(heights, gap), [
      {
        batch,
        width: null,
        lead,
        rows,
        cards: cards && cards.sets.length > 0 ? cards : null,
        hidden,
        long,
      },
    ]);
  });
  settle();
  return { shelves, height: Math.max(0, top - below) };
}

/** Every set that shows, in the order it is read. Not the last one of a batch
 * that was cut short, which stands for the rest. */
export function setsIn({ shelves }: Plan): FileSet[] {
  return shelves.flatMap(({ batches }) =>
    batches.flatMap(({ lead, rows, cards, hidden }) => {
      const shown = [
        ...(lead
          ? [lead.big, ...lead.columns.flatMap((column) => column.tiles)]
          : []),
        ...rows.flatMap((row) => row.tiles),
        ...(cards?.sets ?? []),
      ];
      return hidden > 0 ? shown.slice(0, -1) : shown;
    }),
  );
}

/** Where each part of a batch starts, from the top of the page. */
export function startsOf(
  shelf: Shelf,
  { lead, rows }: Placed,
  { gap, head, caption }: Measures,
): { lead: number; rows: number[]; cards: number } {
  const start = shelf.top + head;
  let top = start + (lead ? lead.height + gap : 0);
  const tops = rows.map((row) => {
    const at = top;
    top += row.height + caption + gap;
    return at;
  });
  return { lead: start, rows: tops, cards: top };
}

/** Where a set is, from the top of the page. */
export function placeIn(
  plan: Plan,
  measures: Measures,
  setKey: string,
): { top: number; height: number } | null {
  const has = (sets: FileSet[]) => sets.some((set) => set.key === setKey);
  for (const shelf of plan.shelves)
    for (const placed of shelf.batches) {
      if (!has(placed.batch.sets)) continue;
      const starts = startsOf(shelf, placed, measures);
      const { rows, cards } = placed;
      const row = rows.findIndex(({ tiles }) => has(tiles));
      if (row !== -1)
        return { top: starts.rows[row]!, height: rows[row]!.height };
      const card = cards?.sets.findIndex((set) => set.key === setKey) ?? -1;
      if (cards && card !== -1)
        return {
          top:
            starts.cards +
            Math.floor(card / cards.across) * (CARD.height + measures.gap),
          height: CARD.height,
        };
      // In the large part, or among those a long batch doesn't show.
      return { top: starts.lead, height: placed.lead?.height ?? shelf.height };
    }
  return null;
}

/** The files that are at a height and under it, with where each one starts. */
export function* filesFrom(
  { shelves }: Plan,
  measures: Measures,
  height: number,
): Generator<{ id: string; top: number }> {
  const all = (tiles: FileSet[], top: number) =>
    tiles.flatMap((set) => set.files.map(({ id }) => ({ id, top })));
  for (const shelf of shelves) {
    if (shelf.top + shelf.height <= height) continue;
    for (const placed of shelf.batches) {
      const starts = startsOf(shelf, placed, measures);
      const { lead, rows, cards } = placed;
      if (lead && starts.lead + lead.height > height)
        yield* all(
          [lead.big, ...lead.columns.flatMap(({ tiles }) => tiles)],
          starts.lead,
        );
      for (const [at, row] of rows.entries())
        if (starts.rows[at]! + row.height > height)
          yield* all(row.tiles, starts.rows[at]!);
      for (const [at, set] of cards?.sets.entries() ?? []) {
        const line = Math.floor(at / cards!.across);
        const top = starts.cards + line * (CARD.height + measures.gap);
        if (top + CARD.height > height) yield* all([set], top);
      }
    }
  }
}

/** Some of a stack of rows, and the room the others need above and below. */
export interface Part {
  start: number;
  end: number;
  above: number;
  under: number;
}

/** The rows that reach into the space between two heights. */
export function partBetween(
  tops: number[],
  heights: number[],
  from: number,
  to: number,
): Part {
  const count = tops.length;
  let start = 0;
  while (start < count && tops[start]! + heights[start]! < from) start += 1;
  let end = start;
  while (end < count && tops[end]! <= to) end += 1;
  if (count === 0) return { start, end, above: 0, under: 0 };
  const first = tops[0]!;
  const foot = tops[count - 1]! + heights[count - 1]!;
  return {
    start,
    end,
    above: start === 0 ? 0 : tops[start - 1]! + heights[start - 1]! - first,
    under: end === count ? 0 : foot - tops[end]!,
  };
}

/** The lines of cards that reach into the space between two heights. */
export function cardsBetween(
  { sets, across }: Cards,
  top: number,
  gap: number,
  from: number,
  to: number,
): Part {
  const lines = Math.ceil(sets.length / across);
  const step = CARD.height + gap;
  const clamp = (line: number) => Math.min(lines, Math.max(0, line));
  const start = clamp(Math.floor((from - top) / step));
  const end = Math.max(start, clamp(Math.ceil((to - top) / step)));
  if (start === end)
    return { start: 0, end: 0, above: 0, under: lines * step - gap };
  return {
    start: start * across,
    end: Math.min(sets.length, end * across),
    above: start * step,
    under: (lines - end) * step,
  };
}

/** The shelves between two heights, found without looking at all of them. */
export function shelvesBetween(
  { shelves }: Plan,
  from: number,
  to: number,
): [start: number, end: number] {
  let low = 0;
  let high = shelves.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const shelf = shelves[middle]!;
    if (shelf.top + shelf.height < from) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (end < shelves.length && shelves[end]!.top <= to) end += 1;
  return [low, end];
}

export function toCss({ share, px }: Span): string {
  const part = `${(share * 100).toFixed(3)}%`;
  return share === 0
    ? `${px.toFixed(1)}px`
    : `calc(${part} ${px < 0 ? "-" : "+"} ${Math.abs(px).toFixed(2)}px)`;
}
