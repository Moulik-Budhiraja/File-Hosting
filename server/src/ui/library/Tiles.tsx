"use client";

/* eslint-disable @next/next/no-img-element -- the server already stores
   several sizes of every picture, so there is nothing to optimise */

import { memo, useCallback, useState } from "react";

import { recentTimeLabel, type Clock } from "@/lib/batches";
import { otherTags } from "@/lib/file-actions";
import {
  ACCESS,
  copySet,
  extensionOf,
  isAnimation,
  lengthLabel,
  sizesFor,
  thumbnailPath,
} from "@/lib/file-view";
import { formatSize } from "@/lib/format";
import { kindOf } from "@/lib/library-query";
import { lookFor, pairOf, pick, type FileSet, type Look } from "@/lib/sets";
import type { FileMetadata, Visibility } from "@/lib/types";
import { CompareIcon, Icon, PlayIcon } from "@/ui/icons";

import { FileName, Highlight } from "./FileName";

// Clicks, keys and drags are handled once by the list around these, found by
// data-id, so a page of hundreds of tiles carries no handlers of its own.

const MARKS = { protected: "person", private: "lock" } as const;

function strictest(files: FileMetadata[]): Visibility {
  const some = (value: Visibility) =>
    files.some((file) => file.visibility === value);
  return some("private")
    ? "private"
    : some("protected")
      ? "protected"
      : "public";
}

function AccessMark({ access }: { access: Visibility }) {
  if (access === "public") return null;
  return (
    <span className="access-mark" title={ACCESS[access].long}>
      <Icon name={MARKS[access]} size={14} />
    </span>
  );
}

/** The copy of each picture that was on the screen last. */
const seen = new Map<string, string>();

/** A picture in the sizes there are, in the reader's own light or dark. */
export function Picture({
  file,
  dark,
  width,
  eager = true,
  onFail,
}: {
  file: FileMetadata;
  /** The one for a dark screen, when there is one. */
  dark?: FileMetadata | null;
  /** How wide it will be, for choosing a size. */
  width: number;
  eager?: boolean;
  onFail?: () => void;
}) {
  const source = thumbnailPath(file);
  // A larger tile wants a larger copy. The one from before shows until then.
  const [known] = useState(() => seen.get(file.id));
  const loaded = useCallback(
    (image: HTMLImageElement) => {
      seen.set(file.id, image.currentSrc);
      image
        .closest<HTMLElement>(".picture-frame")
        ?.style.removeProperty("--known");
    },
    [file.id],
  );
  // One sent with the page can be done before anything listens for it.
  const check = useCallback(
    (image: HTMLImageElement | null) => {
      if (!image?.complete || !image.currentSrc) return;
      if (image.naturalWidth === 0) onFail?.();
      else loaded(image);
    },
    [onFail, loaded],
  );
  if (!source) return null;
  const sizes = sizesFor(width);
  const shade = dark && dark !== file && copySet(dark);
  const image = (
    <img
      className="picture"
      src={source}
      srcSet={copySet(file)}
      sizes={sizes}
      alt=""
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      draggable={false}
      ref={check}
      onLoad={(event) => loaded(event.currentTarget)}
      onError={onFail}
    />
  );
  return (
    <span
      className="picture-frame"
      style={
        {
          "--tint": file.color ?? undefined,
          "--tint-dark": (shade ? dark.color : file.color) ?? undefined,
          "--known": known && `url("${known}")`,
        } as React.CSSProperties
      }
    >
      {shade ? (
        <picture>
          <source
            media="(prefers-color-scheme: dark)"
            srcSet={shade}
            sizes={sizes}
          />
          {image}
        </picture>
      ) : (
        image
      )}
    </span>
  );
}

const PickButton = ({ name, picked }: { name: string; picked: boolean }) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={picked}
    aria-label={`Select ${name}`}
    tabIndex={-1}
    className="pick"
    data-action="pick"
  >
    <Icon name="check" size={16} />
  </button>
);

/** Read out in one piece, with what the picture alone would show. */
function spoken(name: string, ...more: Array<string | null>): string {
  return [name, ...more].filter(Boolean).join(", ");
}

const nameIn = (file: FileMetadata, needle: string) =>
  file.name.toLocaleLowerCase("en-US").includes(needle);

/** What stands for a set on a light or a dark screen. */
export const faceOf = (set: FileSet, look: Look): FileMetadata =>
  pick(set, "after", lookFor(set, look));

/** The one of a set to show: the newest state, or the one a search found. */
export function shownOf(set: FileSet, look: Look, needle = ""): FileMetadata {
  const usual = faceOf(set, look);
  if (!needle || nameIn(usual, needle)) return usual;
  return set.files.find((file) => nameIn(file, needle)) ?? usual;
}

export interface TileProps {
  set: FileSet;
  look: Look;
  shape: number;
  /** Set for a picture that would be blown up to fill its tile. */
  own: number | null;
  width: number;
  href: string;
  picked: boolean;
  /** What a search looks for. Names show under the pictures then. */
  needle: string;
  caption: boolean;
  eager: boolean;
  /** When it was uploaded, where names alone don't tell files apart. */
  time?: string | null;
  /** Files a long batch doesn't show, counted on its last tile. */
  more?: number;
}

export const Tile = memo(
  function Tile({
    set,
    look,
    shape,
    own,
    width,
    href,
    picked,
    needle,
    caption,
    eager,
    time = null,
    more = 0,
  }: TileProps) {
    const [failed, setFailed] = useState<string | null>(null);
    const shown = shownOf(set, look, needle);
    const usual = shown === faceOf(set, look);
    const light = usual ? faceOf(set, "light") : shown;
    const dark = usual ? faceOf(set, "dark") : shown;
    const access = strictest(set.files);
    const kind = kindOf(shown.mime_type);
    const hasPicture =
      thumbnailPath(light) !== null &&
      failed !== (light.stored_image?.version ?? light.id);
    const name = set.files.length > 1 ? set.name : shown.name;
    const several = set.files.length > 1 ? `${set.files.length} files` : null;
    const compares = pairOf(set, lookFor(set, look)) !== null;
    const moves = isAnimation(shown);
    const length = shown.duration ? lengthLabel(shown.duration) : null;
    const fail = useCallback(
      () => setFailed(light.stored_image?.version ?? light.id),
      [light],
    );
    return (
      <li
        className="tile"
        data-id={shown.id}
        data-set={set.key}
        data-picked={picked || undefined}
        data-small={(own !== null && hasPicture) || undefined}
        style={
          {
            "--shape": shape,
            "--own": own === null ? undefined : `${own}px`,
          } as React.CSSProperties
        }
      >
        <a
          className="tile-link"
          href={href}
          aria-label={
            more > 0
              ? `Show ${more} more files`
              : spoken(
                  name,
                  compares && name !== "before and after"
                    ? "before and after"
                    : null,
                  kind === "video"
                    ? `video${length ? ` ${length}` : ""}`
                    : null,
                  moves ? "GIF" : null,
                  several,
                  access === "public" ? null : ACCESS[access].long,
                  time,
                )
          }
          data-action={more > 0 ? "more" : undefined}
          draggable
        >
          <span className="tile-picture">
            {hasPicture ? (
              <Picture
                file={light}
                dark={dark}
                width={width}
                eager={eager}
                onFail={fail}
              />
            ) : (
              <span className="tile-file">
                <span className="tile-format">{extensionOf(shown)}</span>
                {caption ? null : (
                  <>
                    <span className="tile-file-name">
                      <FileName name={shown.name} needle={needle} />
                    </span>
                    <span className="tile-file-size">
                      {formatSize(shown.size)}
                    </span>
                  </>
                )}
              </span>
            )}
            {/* What moves under the pointer is put in here, see hover.ts. */}
            <span className="tile-live" />
            <span className="tile-foot">
              {hasPicture && !caption ? (
                <span className="tile-label">{name}</span>
              ) : null}
              <span className="tile-marks">
                <AccessMark access={access} />
                {kind === "video" ? (
                  <span className="tile-mark">{length ?? <PlayIcon />}</span>
                ) : null}
                {moves ? <span className="tile-mark">GIF</span> : null}
                {compares ? (
                  <span className="tile-mark tile-compares">
                    <CompareIcon />
                  </span>
                ) : null}
                {/* While choosing, as all of them are chosen with it. */}
                {set.files.length > 1 ? (
                  <span className="tile-mark tile-count">
                    {set.files.length}
                  </span>
                ) : null}
              </span>
            </span>
            {more > 0 ? <span className="tile-more">+{more}</span> : null}
          </span>
          {caption ? (
            <span className="tile-caption">
              <FileName name={shown.name} needle={needle} />
              {time ? <span className="tile-time">{time}</span> : null}
            </span>
          ) : null}
        </a>
        {more > 0 ? null : (
          <>
            <PickButton name={name} picked={picked} />
            <button
              type="button"
              className="tile-copy"
              aria-label={`Copy link to ${name}`}
              title="Copy link"
              tabIndex={-1}
              data-action="copy"
            >
              <Icon name="link" size={18} />
            </button>
          </>
        )}
      </li>
    );
  },
  // Sets are put together again for every change, mostly from the same files.
  (before, after) =>
    before.look === after.look &&
    before.shape === after.shape &&
    before.own === after.own &&
    before.href === after.href &&
    before.picked === after.picked &&
    before.needle === after.needle &&
    before.caption === after.caption &&
    before.eager === after.eager &&
    before.time === after.time &&
    before.more === after.more &&
    Math.abs(before.width - after.width) < 1 &&
    before.set.name === after.set.name &&
    before.set.files.length === after.set.files.length &&
    before.set.files.every((file, at) => file === after.set.files[at]),
);

/** A file there is nothing to see of: what it is, its name and its size. */
export const Card = memo(function Card({
  file,
  href,
  picked,
  needle,
  time,
  more,
}: {
  file: FileMetadata;
  href: string;
  picked: boolean;
  needle: string;
  time: string | null;
  more: number;
}) {
  const size = formatSize(file.size);
  const access =
    file.visibility === "public" ? null : ACCESS[file.visibility].long;
  return (
    <li className="card" data-id={file.id} data-picked={picked || undefined}>
      <a
        className="card-link"
        href={href}
        aria-label={
          more > 0
            ? `Show ${more} more files`
            : spoken(file.name, access, size, time)
        }
        data-action={more > 0 ? "more" : undefined}
        draggable
      >
        {more > 0 ? (
          <span className="card-more">{more} more</span>
        ) : (
          <>
            <span className="card-format">{extensionOf(file) || "FILE"}</span>
            <span className="card-text">
              <FileName name={file.name} needle={needle} />
              <span className="card-facts">
                {[size, time].filter(Boolean).join(", ")}
                <AccessMark access={file.visibility} />
              </span>
            </span>
          </>
        )}
      </a>
      {more > 0 ? null : (
        <>
          <PickButton name={file.name} picked={picked} />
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
        </>
      )}
    </li>
  );
});

export const Row = memo(function Row({
  file,
  href,
  picked,
  needle,
  clock,
  tag,
}: {
  file: FileMetadata;
  href: string;
  picked: boolean;
  needle: string;
  clock: Clock;
  /** The one in the title, which every row has. */
  tag: string | null;
}) {
  const [failed, setFailed] = useState(false);
  const fail = useCallback(() => setFailed(true), []);
  const tags = otherTags(file, tag).join(", ");
  const size = formatSize(file.size);
  const time = recentTimeLabel(file.created_at, clock);
  const access =
    file.visibility === "public" ? null : ACCESS[file.visibility].long;
  return (
    <li className="row" data-id={file.id} data-picked={picked || undefined}>
      <PickButton name={file.name} picked={picked} />
      <a
        className="row-link"
        href={href}
        aria-label={spoken(file.name, access, tags, size, time)}
        draggable
      >
        <span className="row-picture">
          {thumbnailPath(file) && !failed ? (
            <Picture file={file} width={72} onFail={fail} />
          ) : (
            <span className="row-format">{extensionOf(file)}</span>
          )}
        </span>
        <span className="row-name">
          <FileName name={file.name} needle={needle} />
          <AccessMark access={file.visibility} />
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
