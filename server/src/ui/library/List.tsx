"use client";

import { forwardRef, useImperativeHandle, useRef } from "react";

import type { Clock } from "@/lib/batches";
import type { FileMetadata } from "@/lib/types";

import { useVisible, type GridHandle } from "./Grid";
import { Row } from "./Tiles";

/** Every row is this tall with the space under it, as in library.css. */
const ROW = 60;

interface ListProps {
  active: boolean;
  files: FileMetadata[];
  clock: Clock;
  needle: string;
  /** The tag in the title. */
  tag: string | null;
  picked: ReadonlySet<string>;
  hrefOf: (id: string) => string;
}

/** One line per file. */
export const List = forwardRef<GridHandle, ListProps>(function List(
  { active, files, clock, needle, tag, picked, hrefOf },
  handle,
) {
  const column = useRef<HTMLUListElement>(null);
  const [from, to] = useVisible(column, active);
  const start = Math.min(files.length, Math.floor(from / ROW));
  const end = Math.min(files.length, Math.ceil(to / ROW));

  useImperativeHandle(
    handle,
    () => ({
      find: (id) => {
        const at = files.findIndex((file) => file.id === id);
        return at === -1 ? null : { top: at * ROW, height: ROW };
      },
      filesFrom: (height) => {
        const first = Math.max(0, Math.floor(height / ROW));
        return files
          .slice(first)
          .map(({ id }, at) => ({ id, top: (first + at) * ROW }));
      },
    }),
    [files],
  );

  return (
    <div className="file-list">
      <div className="file-list-head" aria-hidden="true">
        <span>Name</span>
        <span>Tag</span>
        <span>Size</span>
        <span>Uploaded</span>
      </div>
      <ul
        ref={column}
        style={{
          paddingTop: start * ROW,
          paddingBottom: (files.length - end) * ROW,
        }}
      >
        {files.slice(start, end).map((file) => (
          <Row
            key={file.id}
            file={file}
            href={hrefOf(file.id)}
            picked={picked.has(file.id)}
            needle={needle}
            clock={clock}
            tag={tag}
          />
        ))}
      </ul>
    </div>
  );
});
