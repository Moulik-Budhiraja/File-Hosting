"use client";

/* eslint-disable @next/next/no-img-element -- the server already stores a
   small and a large copy of every picture, so there is nothing to optimise */

import { memo, useCallback, useState } from "react";

import type { Batch, Clock } from "@/lib/batches";
import { recentTimeLabel } from "@/lib/batches";
import { otherTags } from "@/lib/file-actions";
import { ACCESS, extensionOf, thumbnailPath } from "@/lib/file-view";
import { formatSize } from "@/lib/format";
import { kindOf } from "@/lib/library-query";
import type { FileMetadata } from "@/lib/types";
import { FileIcon, Icon, PlayIcon } from "@/ui/icons";

import { FileName, Highlight } from "./FileName";

// Clicks, keys and drags are handled once by the list around these, found by
// data-id, so a page of hundreds of tiles carries no handlers of its own.

function AccessMark({ file }: { file: FileMetadata }) {
  if (file.visibility === "public") return null;
  return (
    <span className="access-mark" title={ACCESS[file.visibility].long}>
      <Icon
        name={file.visibility === "private" ? "lock" : "person"}
        size={14}
      />
      <span className="visually-hidden">{ACCESS[file.visibility].long}</span>
    </span>
  );
}

const UNKNOWN_SIZE = { width: 300, height: 200 };

/** Lets the stylesheet size a tile's picture, and what sits on it, alike. */
function pictureStyle(file: FileMetadata): React.CSSProperties | undefined {
  const size = file.stored_image;
  return size
    ? ({
        "--ratio": size.width / size.height,
        "--natural": `${size.width}px`,
      } as React.CSSProperties)
    : undefined;
}

function Picture({
  file,
  eager,
  small = false,
}: {
  file: FileMetadata;
  eager: boolean;
  small?: boolean;
}) {
  const source = thumbnailPath(file);
  const [failed, setFailed] = useState<string | null>(null);
  // A picture sent with the page can fail before anything listens for it.
  const check = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete && image.naturalWidth === 0 && image.currentSrc)
      setFailed(image.getAttribute("src"));
  }, []);
  const label = extensionOf(file);
  if (!source || failed === source)
    return (
      <span className="picture picture-none">
        {small && label ? label : <FileIcon label={label} />}
      </span>
    );
  const { width, height } = file.stored_image ?? UNKNOWN_SIZE;
  return (
    <img
      className="picture"
      src={source}
      alt=""
      width={width}
      height={height}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      draggable={false}
      ref={check}
      onError={() => setFailed(source)}
    />
  );
}

interface FileProps {
  file: FileMetadata;
  href: string;
  picked: boolean;
  needle: string;
  /** Near the top of the page, so worth fetching before anything else. */
  eager: boolean;
}

const PickButton = ({
  file,
  picked,
}: {
  file: FileMetadata;
  picked: boolean;
}) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={picked}
    aria-label={`Select ${file.name}`}
    tabIndex={-1}
    className="pick"
    data-action="pick"
  >
    <Icon name="check" size={16} />
  </button>
);

/** Read out in one piece. On screen a long name is in two, so it can shorten in
 * the middle. */
function spoken(file: FileMetadata, ...more: Array<string | null>): string {
  const access =
    file.visibility === "public" ? null : ACCESS[file.visibility].long;
  return [file.name, access, ...more].filter(Boolean).join(", ");
}

export const Tile = memo(function Tile({
  file,
  href,
  picked,
  needle,
  eager,
  time = null,
}: FileProps & {
  /** When it was uploaded, where names alone don't tell files apart. */
  time?: string | null;
}) {
  return (
    <li
      className="tile"
      data-id={file.id}
      data-picked={picked || undefined}
      style={pictureStyle(file)}
    >
      <a
        className="tile-link"
        href={href}
        aria-label={spoken(file, time)}
        draggable
      >
        <span className="tile-picture">
          <Picture file={file} eager={eager} />
          {kindOf(file.mime_type) === "video" ? (
            <span className="play">
              <PlayIcon />
            </span>
          ) : null}
        </span>
        <span className="tile-name">
          <AccessMark file={file} />
          <FileName name={file.name} needle={needle} />
        </span>
        {time ? <span className="tile-time">{time}</span> : null}
      </a>
      <PickButton file={file} picked={picked} />
      <button
        type="button"
        className="tile-copy"
        aria-label={`Copy link to ${file.name}`}
        title="Copy link"
        tabIndex={-1}
        data-action="copy"
      >
        <Icon name="link" size={18} />
      </button>
    </li>
  );
});

export const Row = memo(function Row({
  file,
  href,
  picked,
  needle,
  eager,
  clock,
  tag,
}: FileProps & {
  clock: Clock;
  /** The one in the title, which every row has. */
  tag: string | null;
}) {
  const tags = otherTags(file, tag).join(", ");
  const size = formatSize(file.size);
  const time = recentTimeLabel(file.created_at, clock);
  return (
    <li className="row" data-id={file.id} data-picked={picked || undefined}>
      <PickButton file={file} picked={picked} />
      <a
        className="row-link"
        href={href}
        aria-label={spoken(file, tags, size, time)}
        draggable
      >
        <span className="row-picture">
          <Picture file={file} eager={eager} small />
        </span>
        <span className="row-name">
          <FileName name={file.name} needle={needle} />
          <AccessMark file={file} />
        </span>
        <span className="row-tag">
          <Highlight text={tags} needle={needle} />
        </span>
        <span className="row-size">{size}</span>
        <span className="row-time">{time}</span>
      </a>
      <button
        type="button"
        className="row-copy"
        aria-label={`Copy link to ${file.name}`}
        title="Copy link"
        tabIndex={-1}
        data-action="copy"
      >
        <Icon name="link" size={18} />
      </button>
    </li>
  );
});

export function BatchHead({
  batch,
  needle,
  tagHref,
  onOpenTag,
  children,
}: {
  batch: Batch;
  needle: string;
  tagHref: string | null;
  onOpenTag: () => void;
  children?: React.ReactNode;
}) {
  return (
    <header className="batch-head">
      {batch.tag === null ? (
        <h2>{batch.day}</h2>
      ) : (
        <>
          <h2>
            {tagHref ? (
              <a
                href={tagHref}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                  event.preventDefault();
                  onOpenTag();
                }}
              >
                <Highlight text={batch.tag} needle={needle} />
              </a>
            ) : (
              batch.tag
            )}
          </h2>
          <span className="batch-day">{batch.day}</span>
        </>
      )}
      {children}
    </header>
  );
}
