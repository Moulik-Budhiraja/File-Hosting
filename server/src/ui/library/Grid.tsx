"use client";

import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { hourLabel, timeLabel, type Batch, type Clock } from "@/lib/batches";
import {
  cardsBetween,
  countOf,
  filesFrom,
  partBetween,
  placeIn,
  shapeOf,
  shelvesBetween,
  smallWidth,
  startsOf,
  toCss,
  type Measures,
  type Placed,
  type Plan,
} from "@/lib/layout";
import type { FileSet, Look } from "@/lib/sets";

import { TagName } from "./TagName";
import { Card, shownOf, Tile } from "./Tiles";

/** What the server sends before the browser says how far down it is. */
const FIRST = 1800;

/**
 * The part of a long column that is drawn: what is on the screen and some way
 * past it. The rest is only empty space of the right height.
 */
export function useVisible(
  column: React.RefObject<HTMLElement | null>,
  active: boolean,
): [from: number, to: number] {
  const [span, setSpan] = useState<[number, number]>([0, FIRST]);
  const current = useRef(span);
  useLayoutEffect(() => {
    if (!active) return;
    const look = (event?: Event) => {
      const element = column.current;
      if (!element) return;
      const top = -element.getBoundingClientRect().top;
      const screen = window.innerHeight;
      const [from, to] = current.current;
      if ((from <= 0 || from <= top - screen / 2) && to >= top + screen * 1.6)
        return;
      const next: [number, number] = [
        Math.max(0, top - screen * 1.25),
        top + screen * 2.75,
      ];
      const blank = top < from || top + screen > to;
      current.current = next;
      // After a jump there would be a moment with nothing to see.
      if (blank && event) flushSync(() => setSpan(next));
      else setSpan(next);
    };
    look();
    window.addEventListener("scroll", look, { passive: true });
    window.addEventListener("resize", look);
    return () => {
      window.removeEventListener("scroll", look);
      window.removeEventListener("resize", look);
    };
  }, [column, active]);
  return span;
}

export interface GridHandle {
  /** Where a set is, from the top of the grid. */
  find: (setKey: string) => { top: number; height: number } | null;
  /** The files at a height and below it. */
  filesFrom: (height: number) => Iterable<{ id: string; top: number }>;
}

interface GridProps {
  active: boolean;
  plan: Plan;
  measures: Measures;
  clock: Clock;
  look: Look;
  needle: string;
  captions: boolean;
  picked: ReadonlySet<string>;
  projects: ReadonlySet<string>;
  opened: ReadonlySet<string>;
  hrefOf: (id: string) => string;
  tagHrefOf: (batch: Batch) => string | null;
}

function Title({
  placed,
  needle,
  projects,
  opened,
  tagHref,
}: {
  placed: Placed;
  needle: string;
  projects: ReadonlySet<string>;
  opened: boolean;
  tagHref: string | null;
}) {
  const { batch } = placed;
  const label = [batch.tag, batch.day].filter(Boolean).join(", ");
  const name = batch.tag ? (
    <TagName name={batch.tag} projects={projects} needle={needle} />
  ) : null;
  return (
    <header className="batch-head">
      {name ? (
        <>
          <h2>
            {tagHref ? (
              <a href={tagHref} data-action="tag" data-batch={batch.key}>
                {name}
              </a>
            ) : (
              name
            )}
          </h2>
          <span className="batch-day">{batch.day}</span>
        </>
      ) : (
        <h2>{batch.day}</h2>
      )}
      <span className="batch-actions">
        {placed.long && opened ? (
          <button
            type="button"
            className="link-button"
            data-action="fold"
            data-batch={batch.key}
          >
            Show less
          </button>
        ) : null}
        <button
          type="button"
          className="link-button batch-copy"
          tabIndex={-1}
          data-action="copy-batch"
          data-batch={batch.key}
          aria-label={`${batch.files.length === 1 ? "Copy link" : "Copy links"} to ${label}`}
        >
          {batch.files.length === 1 ? "Copy link" : "Copy links"}
        </button>
      </span>
    </header>
  );
}

export const Grid = forwardRef<GridHandle, GridProps>(function Grid(
  {
    active,
    plan,
    measures,
    clock,
    look,
    needle,
    captions,
    picked,
    projects,
    opened,
    hrefOf,
    tagHrefOf,
  },
  handle,
) {
  const column = useRef<HTMLDivElement>(null);
  const [from, to] = useVisible(column, active);
  const [start, end] = shelvesBetween(plan, from, to);
  const shelves = plan.shelves.slice(start, end);
  const above = shelves[0]?.top ?? 0;
  const last = shelves.at(-1);
  const under = last ? plan.height - last.top - last.height : 0;

  useImperativeHandle(
    handle,
    () => ({
      find: (setKey) => placeIn(plan, measures, setKey),
      filesFrom: (height) => filesFrom(plan, measures, height),
    }),
    [plan, measures],
  );

  const tile = (
    set: FileSet,
    height: number,
    top: number,
    timeOf: typeof hourLabel | null,
    more: number,
  ) => {
    const shape = shapeOf(set);
    const shown = shownOf(set, look, needle);
    return (
      <Tile
        key={set.key}
        set={set}
        look={look}
        shape={shape}
        own={smallWidth(set)}
        width={height * shape}
        href={hrefOf(shown.id)}
        picked={set.files.every((file) => picked.has(file.id))}
        needle={needle}
        caption={captions}
        eager={top < 1000 || from > 0}
        time={timeOf?.(shown.created_at, clock) ?? null}
        more={more}
      />
    );
  };

  return (
    <div
      ref={column}
      className="shelves"
      style={
        {
          "--gap": `${measures.gap}px`,
          "--aside": `${measures.aside}px`,
          "--below": `${measures.below}px`,
          // Whole pixels, which every browser writes the same way.
          paddingTop: Math.round(above),
          paddingBottom: Math.max(0, Math.round(under)),
        } as React.CSSProperties
      }
    >
      {shelves.map((shelf) => (
        <div key={shelf.key} className="shelf">
          {shelf.batches.map((placed) => {
            const { batch, lead, rows, cards, hidden, long, width } = placed;
            // Names that more than one has don't tell them apart.
            const names = new Map<string, number>();
            for (const set of batch.sets) {
              const { name } = shownOf(set, look, needle);
              names.set(name, (names.get(name) ?? 0) + 1);
            }
            const timed = (set: FileSet) =>
              names.get(shownOf(set, look, needle).name)! > 1
                ? batch.spans
                  ? timeLabel
                  : hourLabel
                : null;
            const last = cards?.sets.at(-1) ?? rows.at(-1)?.tiles.at(-1);
            const moreOf = (set: FileSet) =>
              hidden > 0 && set === last ? hidden + countOf([set]) : 0;
            // A tag can have hundreds of files from one day.
            const starts = startsOf(shelf, placed, measures);
            const part = partBetween(
              starts.rows,
              rows.map((row) => row.height + measures.caption),
              from,
              to,
            );
            const some =
              cards &&
              cardsBetween(cards, starts.cards, measures.gap, from, to);
            return (
              <section
                key={batch.key}
                className="batch"
                data-opened={(long && opened.has(batch.key)) || undefined}
                aria-label={[batch.tag, batch.day].filter(Boolean).join(", ")}
                style={width ? { width: toCss(width) } : undefined}
              >
                <Title
                  placed={placed}
                  needle={needle}
                  projects={projects}
                  opened={opened.has(batch.key)}
                  tagHref={tagHrefOf(batch)}
                />
                {lead ? (
                  <div className="lead">
                    <ul className="tiles lead-big">
                      {tile(
                        lead.big,
                        lead.height,
                        shelf.top,
                        timed(lead.big),
                        0,
                      )}
                    </ul>
                    {lead.columns.map(({ tiles, width: wide }) => (
                      <ul
                        key={tiles[0]!.key}
                        className="tiles lead-column"
                        style={{ width: toCss(wide) }}
                      >
                        {tiles.map((set) =>
                          tile(
                            set,
                            lead.height / tiles.length,
                            shelf.top,
                            timed(set),
                            moreOf(set),
                          ),
                        )}
                      </ul>
                    ))}
                  </div>
                ) : null}
                {rows.length > 0 ? (
                  <div className="tile-rows">
                    {part.above > 0 ? (
                      <div style={{ height: Math.round(part.above) }} />
                    ) : null}
                    {rows.slice(part.start, part.end).map((row, at) => (
                      <ul
                        key={row.tiles[0]!.key}
                        className="tiles tiles-row"
                        style={
                          row.most
                            ? { maxWidth: Math.round(row.most) }
                            : undefined
                        }
                      >
                        {row.tiles.map((set) =>
                          tile(
                            set,
                            row.height,
                            starts.rows[part.start + at]!,
                            timed(set),
                            moreOf(set),
                          ),
                        )}
                      </ul>
                    ))}
                    {part.under > 0 ? (
                      <div style={{ height: Math.round(part.under) }} />
                    ) : null}
                  </div>
                ) : null}
                {cards && some ? (
                  <ul
                    className="cards"
                    style={
                      {
                        "--across": cards.across,
                        paddingTop: some.above,
                        paddingBottom: some.under,
                      } as React.CSSProperties
                    }
                  >
                    {cards.sets.slice(some.start, some.end).map((set) => (
                      <Card
                        key={set.key}
                        file={set.files[0]!}
                        href={hrefOf(set.key)}
                        picked={picked.has(set.key)}
                        needle={needle}
                        time={
                          timed(set)?.(set.files[0]!.created_at, clock) ?? null
                        }
                        more={moreOf(set)}
                      />
                    ))}
                  </ul>
                ) : null}
              </section>
            );
          })}
        </div>
      ))}
    </div>
  );
});
