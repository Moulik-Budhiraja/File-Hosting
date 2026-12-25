"use client";

import { memo, useMemo } from "react";

import { dayLabel, type Clock } from "@/lib/batches";
import { extensionOf, thumbnailPath } from "@/lib/file-view";
import { toSets, type FileSet } from "@/lib/sets";
import type { FileMetadata, LibrarySummary } from "@/lib/types";
import { NavLink } from "@/ui/ConsoleShell";

import { TagName } from "./TagName";
import { faceOf, Picture } from "./Tiles";

/** Enough of a tag's newest files to find three different pictures in. */
const LOOKED_AT = 24;

/** The newest pictures of every tag. Files run from the newest to the oldest. */
export function coversOf(files: FileMetadata[]): Map<string, FileSet[]> {
  const newest = new Map<string, FileMetadata[]>();
  for (const file of files)
    for (const tag of file.tags.length > 0 ? file.tags : [""]) {
      const some = newest.get(tag);
      if (!some) newest.set(tag, [file]);
      else if (some.length < LOOKED_AT) some.push(file);
    }
  return new Map(
    [...newest].map(([tag, some]) => {
      const sets = toSets(some);
      const seen = sets.filter((set) => thumbnailPath(set.files[0]!));
      return [tag, (seen.length > 0 ? seen : sets).slice(0, 3)];
    }),
  );
}

const Part = ({ set, width }: { set: FileSet; width: number }) => {
  const light = faceOf(set, "light");
  return (
    <span className="cover-part">
      {thumbnailPath(light) ? (
        <Picture
          file={light}
          dark={faceOf(set, "dark")}
          width={width}
          eager={false}
        />
      ) : (
        <span className="cover-format">{extensionOf(light)}</span>
      )}
    </span>
  );
};

/** One large picture and two small ones, joined into one. */
export const TagCover = memo(function TagCover({
  sets,
  width,
}: {
  sets: FileSet[];
  width: number;
}) {
  return (
    <span className="cover" data-parts={sets.length} aria-hidden="true">
      {sets.map((set, at) => (
        <Part
          key={set.key}
          set={set}
          // Pictures are cut to fit, so they are drawn wider than they show.
          width={at === 0 ? width : width / 2}
        />
      ))}
    </span>
  );
});

const number = new Intl.NumberFormat("en-US");

export function Tags({
  clock,
  summary,
  files,
  projects,
  hrefOf,
}: {
  clock: Clock;
  summary: LibrarySummary | null;
  files: FileMetadata[];
  projects: ReadonlySet<string>;
  /** Null is for files with no tag. */
  hrefOf: (tag: string | null) => string;
}) {
  const covers = useMemo(() => coversOf(files), [files]);
  if (!summary)
    return (
      <p className="visually-hidden" role="status">
        Loading…
      </p>
    );
  const { tags, untagged } = summary;
  if (tags.length === 0 && !untagged)
    return (
      <div className="state">
        <h2>No tags</h2>
      </div>
    );
  return (
    <ul className="tag-grid">
      {[...tags, ...(untagged ? [{ ...untagged, name: null }] : [])].map(
        ({ name, count, last_uploaded_at: last }) => (
          <li key={name ?? "\0"} className="tag-card">
            <NavLink
              href={hrefOf(name)}
              aria-label={`${name ?? "Untagged"}, ${number.format(count)} ${count === 1 ? "file" : "files"}`}
            >
              <TagCover sets={covers.get(name ?? "") ?? []} width={330} />
              <span className="tag-line">
                {name === null ? (
                  <span className="tag-name">Untagged</span>
                ) : (
                  <TagName name={name} projects={projects} />
                )}
                <span className="tag-day">{dayLabel(last, clock)}</span>
              </span>
            </NavLink>
          </li>
        ),
      )}
    </ul>
  );
}
