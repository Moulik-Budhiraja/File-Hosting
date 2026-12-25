"use client";

import { ACCESS, ACCESS_ORDER } from "@/lib/file-view";
import type { Kind, LibraryQuery } from "@/lib/library-query";
import { Menu, type MenuAnchor } from "@/ui/Menu";
import { Segments } from "@/ui/Segments";

import type { LibraryLayout } from "./Library";

const KINDS: Array<{ value: Kind | "all"; label: string }> = [
  { value: "all", label: "All" },
  { value: "image", label: "Pictures" },
  { value: "video", label: "Videos" },
  { value: "other", label: "Other" },
];

export const KIND_NAMES = Object.fromEntries(
  KINDS.map(({ value, label }) => [value, label]),
) as Record<Kind, string>;

function Choice<T extends string>({
  id,
  label,
  ...choice
}: {
  id: string;
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="field">
      <span className="label" id={id}>
        {label}
      </span>
      <Segments labelledBy={id} {...choice} />
    </div>
  );
}

/** How the library looks and what of it shows, in one place. */
export function FilterPanel({
  anchor,
  query,
  layout,
  others,
  narrowed,
  onLayout,
  onQuery,
  onClear,
  onSelect,
  onClose,
}: {
  anchor: MenuAnchor;
  query: LibraryQuery;
  layout: LibraryLayout;
  /** Other people have files here too. */
  others: boolean;
  narrowed: boolean;
  onLayout: (layout: LibraryLayout) => void;
  onQuery: (query: LibraryQuery) => void;
  onClear: () => void;
  onSelect: () => void;
  onClose: () => void;
}) {
  return (
    <Menu
      label="View and filter"
      role="dialog"
      className="menu-panel"
      anchor={anchor}
      onClose={onClose}
    >
      <Choice
        id="filter-layout"
        label="Layout"
        options={[
          { value: "grid", label: "Grid" },
          { value: "list", label: "List" },
        ]}
        value={layout}
        onChange={onLayout}
      />
      <Choice
        id="filter-kind"
        label="Kind"
        options={KINDS}
        value={query.kind ?? "all"}
        onChange={(value) =>
          onQuery({ ...query, kind: value === "all" ? null : value })
        }
      />
      <Choice
        id="filter-access"
        label="Who can open it"
        options={[
          { value: "all" as const, label: "All" },
          ...ACCESS_ORDER.map((value) => ({
            value,
            label: ACCESS[value].short,
          })),
        ]}
        value={query.visibility ?? "all"}
        onChange={(value) =>
          onQuery({ ...query, visibility: value === "all" ? null : value })
        }
      />
      {others || query.mine ? (
        <Choice
          id="filter-owner"
          label="Uploaded by"
          options={[
            { value: "all", label: "Everyone" },
            { value: "mine", label: "You" },
          ]}
          value={query.mine ? "mine" : "all"}
          onChange={(value) => onQuery({ ...query, mine: value === "mine" })}
        />
      ) : null}
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={query.archive === "tar.gz"}
          onChange={(event) =>
            onQuery({
              ...query,
              archive: event.target.checked ? "tar.gz" : null,
            })
          }
        />
        Folders only
      </label>
      <div className="panel-actions">
        {/* With a mouse, a tile has a circle for this. */}
        <button
          type="button"
          className="button touch-only"
          onClick={() => {
            onSelect();
            onClose();
          }}
        >
          Select files
        </button>
        {narrowed ? (
          <button type="button" className="link-button" onClick={onClear}>
            Clear filters
          </button>
        ) : null}
      </div>
    </Menu>
  );
}
