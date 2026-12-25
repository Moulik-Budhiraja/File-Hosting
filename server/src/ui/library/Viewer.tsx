"use client";

/* eslint-disable @next/next/no-img-element -- the server already stores
   several sizes of every picture, so there is nothing to optimise */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { timeLabel, type Clock } from "@/lib/batches";
import {
  ACCESS,
  ACCESS_ORDER,
  accessPhrase,
  copyPath,
  extensionOf,
  isTextFile,
  largePath,
  lengthLabel,
  rawPath,
} from "@/lib/file-view";
import { formatSize } from "@/lib/format";
import { kindOf } from "@/lib/library-query";
import {
  hasBoth,
  lookFor,
  pairOf,
  pick,
  placeOf,
  type Age,
  type FileSet,
  type Look,
} from "@/lib/sets";
import type { FileMetadata, TagSummary, Visibility } from "@/lib/types";
import { isPhone, prefersStill, useLook } from "@/lib/use-look";
import { FileIcon, Icon, MoreIcon } from "@/ui/icons";
import { anchorTo, Menu, type MenuAnchor } from "@/ui/Menu";
import { Segments } from "@/ui/Segments";

import { FileName } from "./FileName";
import {
  PairStage,
  PictureStage,
  showsPicture,
  type Size,
} from "./PictureStage";
import { TagPicker } from "./TagPicker";
import { Picture } from "./Tiles";
import { ghostOf, grow, type Ghost, type Origin } from "./zoom";

const TEXT_LIMIT = 256 * 1024;

function StageNone({ label, note }: { label: string; note: string }) {
  return (
    <div className="stage-none">
      <FileIcon label={label} />
      <p>{note}</p>
    </div>
  );
}

const FAILED = "Couldn’t load this file";

function playUnlessStill(video: HTMLVideoElement | null): void {
  if (!video || prefersStill()) return;
  // Refused when nothing was clicked yet. The controls are there for that.
  void video.play()?.catch(() => undefined);
}

function TextStage({ file }: { file: FileMetadata }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // A refreshed list has new records for the same files, so go by the values.
  const path = rawPath(file);
  const { size } = file;
  useEffect(() => {
    const request = new AbortController();
    fetch(path, {
      signal: request.signal,
      headers: size > 0 ? { range: `bytes=0-${TEXT_LIMIT - 1}` } : {},
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("unavailable");
        setText(await response.text());
      })
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [path, size]);
  if (failed) return <StageNone label={extensionOf(file)} note={FAILED} />;
  if (text === null) return null;
  if (text.includes("\0"))
    return (
      <StageNone label={extensionOf(file)} note="No preview for this file" />
    );
  return (
    <div className="stage-text" tabIndex={0}>
      <pre>{text}</pre>
      {file.size > TEXT_LIMIT ? (
        <p className="muted">Showing the first 256 KB</p>
      ) : null}
    </div>
  );
}

/** A mouse leaves the keyboard to the viewer, where Space closes it. */
const keepFocus = (event: React.MouseEvent) => event.preventDefault();

type Side = Age | "compare";

const SIDES: Record<Side, string> = {
  before: "Before",
  compare: "Compare",
  after: "After",
};

export interface ViewerProps {
  /** The file and the others that show the same thing. */
  set: FileSet;
  file: FileMetadata;
  /** Of the original picture, once that is known. */
  /** The size of an original, once its own record is here. */
  sizeOf: (file: FileMetadata) => Size | null;
  clock: Clock;
  tags: TagSummary[];
  ownerName: string | null;
  isOwner: boolean;
  canManage: boolean;
  /** What was uploaded along with it, this one included. */
  strip: FileSet[];
  previous: FileSet | null;
  next: FileSet | null;
  /** Shows before and after side by side wherever there are both. */
  compare: boolean;
  onCompare: (compare: boolean) => void;
  info: boolean;
  onInfo: (info: boolean) => void;
  /** Where its tile is, for the picture to come from. */
  from: Origin | null;
  /** Gets the picture as it was last seen here. */
  onGone: (ghost: Ghost | null) => void;
  onGo: (id: string) => void;
  onClose: () => void;
  /** The two files on screen when they are being compared. */
  onCopyLink: (files: FileMetadata[]) => Promise<boolean>;
  onAccess: (visibility: Visibility) => void;
  onTag: (operation: "add" | "remove", tag: string) => void;
  onMore: (anchor: MenuAnchor) => void;
  /** Another layer is open on top and owns the keyboard. */
  covered: boolean;
}

export function Viewer({
  set,
  file,
  sizeOf,
  clock,
  tags,
  ownerName,
  isOwner,
  canManage,
  strip,
  previous,
  next,
  compare,
  onCompare,
  info,
  onInfo,
  from,
  onGone,
  onGo,
  onClose,
  onCopyLink,
  onAccess,
  onTag,
  onMore,
  covered,
}: ViewerProps) {
  const panel = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const stageBox = useRef<HTMLDivElement>(null);
  const strips = useRef<HTMLDivElement>(null);
  const stepping = useRef(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [measured, setMeasured] = useState<Size | null>(null);
  const [length, setLength] = useState<number | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState(50);
  const [opening, setOpening] = useState(from !== null);
  const [first] = useState(file.id);
  const addTag = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState<MenuAnchor | null>(null);

  const kind = kindOf(file.mime_type);
  const { age, look } = placeOf(set, file.id);
  const pair = pairOf(set, look);
  const under =
    first === (pair?.after ?? file).id && first === file.id
      ? (from?.source ?? null)
      : null;
  // Not every file comes in both, and one that doesn't changes no one's mind.
  const screen = useLook();
  const [chosen, setChosen] = useState<Look | null>(null);
  const wanted = chosen ?? screen;
  const comparing = compare && pair !== null;
  const beside = comparing && !pair.even;
  const side: Side = comparing ? "compare" : age;
  const sides: Side[] = !hasBoth(set, "ages")
    ? []
    : pairOf(set, lookFor(set, look))
      ? ["before", "compare", "after"]
      : ["before", "after"];
  const original = sizeOf(file) ?? measured;
  const several = set.files.length > 1;

  const usual = useCallback(
    (target: FileSet, to: Age = comparing ? "after" : age) =>
      pick(target, to, lookFor(target, wanted)),
    [comparing, age, wanted],
  );
  const goTo = useCallback(
    (target: FileSet) => onGo(usual(target).id),
    [onGo, usual],
  );
  const show = useCallback(
    (to: Side) => {
      onCompare(to === "compare");
      onGo(
        (to === "compare"
          ? pick(set, "after", lookFor(set, look))
          : pick(set, to, look)
        ).id,
      );
    },
    [onCompare, onGo, set, look],
  );

  useEffect(() => {
    setZoomed(false);
    setAt(50);
  }, [set.key]);
  useEffect(() => {
    setCopied(false);
    setFailed(false);
    setLength(null);
    setMeasured(null);
    setPicker(null);
  }, [file.id]);

  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);

  // The picture comes out of its tile, and goes back into it at the end.
  const gone = useRef(onGone);
  gone.current = onGone;
  const isZoomed = useRef(zoomed);
  isZoomed.current = zoomed;
  useLayoutEffect(() => {
    const animation = frame.current ? grow(frame.current, from) : null;
    const settle = () => setOpening(false);
    if (animation) animation.finished.then(settle, settle);
    else settle();
    return () => {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- as it is last
      gone.current(isZoomed.current ? null : ghostOf(frame.current));
    };
    // Only for the file it opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    strips.current
      ?.querySelector("[aria-current]")
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [set.key]);

  // The rest of the set and its neighbours load early, so going to one of
  // them shows it in the same frame.
  const held = useRef<HTMLImageElement[]>([]);
  useEffect(() => {
    const near = [
      ...set.files,
      ...[next, previous].flatMap((each) =>
        each ? [usual(each, "after"), usual(each, "before")] : [],
      ),
    ];
    const timer = setTimeout(() => {
      held.current = [...new Set(near)].flatMap((each) => {
        const source = largePath(each);
        if (!source) return [];
        const image = new Image();
        image.src = source;
        return [image];
      });
    }, 80);
    return () => clearTimeout(timer);
  }, [set, next, previous, usual]);

  const onScreen = comparing && pair ? [pair.after, pair.before] : [file];
  const copy = async () => {
    if (await onCopyLink(onScreen)) setCopied(true);
  };
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1_600);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (covered || picker) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("input, textarea, [contenteditable]")) return;
      // These move with the same arrow keys.
      const inMedia = target.closest(
        "video, audio, [role=radiogroup], [role=slider]",
      );
      const command = event.metaKey || event.ctrlKey;
      if (event.key.startsWith("Arrow")) {
        // With another key they are the browser's own, like Back.
        if (command || event.altKey || event.shiftKey) return;
        // A held key goes no faster than the pictures can be drawn.
        if (event.repeat && !inMedia) {
          event.preventDefault();
          if (stepping.current) return;
          stepping.current = true;
          requestAnimationFrame(() => (stepping.current = false));
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (zoomed) setZoomed(false);
        else if (info && isPhone()) onInfo(false);
        else onClose();
      } else if (
        event.key === " " &&
        !target.closest("button, a") &&
        !inMedia
      ) {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft" && previous && !inMedia) {
        event.preventDefault();
        goTo(previous);
      } else if (event.key === "ArrowRight" && next && !inMedia) {
        event.preventDefault();
        goTo(next);
      } else if (
        (event.key === "ArrowUp" || event.key === "ArrowDown") &&
        !inMedia &&
        stageBox.current?.querySelector("[data-tall]")
      ) {
        event.preventDefault();
        stageBox.current.scrollBy({
          top: event.key === "ArrowUp" ? -120 : 120,
          behavior: prefersStill() ? "auto" : "smooth",
        });
      } else if (
        (event.key === "ArrowUp" || event.key === "ArrowDown") &&
        sides.length > 0 &&
        !inMedia &&
        !zoomed
      ) {
        event.preventDefault();
        const to =
          sides[sides.indexOf(side) + (event.key === "ArrowUp" ? -1 : 1)];
        if (to) show(to);
      } else if (event.key === "i" && !command) {
        onInfo(!info);
      } else if (
        event.key === "c" &&
        command &&
        !window.getSelection()?.toString()
      ) {
        event.preventDefault();
        void copy();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  const fail = useCallback(() => setFailed(true), []);
  const size = original ?? file.stored_image ?? null;
  const stage = failed ? (
    <StageNone label={extensionOf(file)} note={FAILED} />
  ) : beside ? (
    <PairStage
      key={set.key}
      ref={frame}
      before={pair.before}
      after={pair.after}
      under={under}
      zoomed={zoomed}
      originals={[sizeOf(pair.before), sizeOf(pair.after)]}
      onZoom={setZoomed}
      onFail={fail}
    />
  ) : showsPicture(file) ||
    (kind === "other" && file.stored_image && !isTextFile(file)) ? (
    <PictureStage
      key={set.key}
      ref={frame}
      file={pair ? pair.after : file}
      before={pair?.before ?? null}
      under={under}
      shared={pair && !pair.even ? pair.ratio : null}
      // The line comes in once the picture is where it belongs.
      at={
        !pair ? 0 : comparing ? (opening ? 0 : at) : age === "before" ? 100 : 0
      }
      comparing={comparing && !opening}
      zoomed={zoomed}
      original={kind === "image" ? original : null}
      onAt={setAt}
      onZoom={setZoomed}
      onFail={fail}
    />
  ) : kind === "video" ? (
    <div
      key={file.id}
      ref={frame}
      className="stage-frame stage-video"
      style={
        {
          "--ratio": size ? size.width / size.height : 16 / 9,
          "--natural": `${size?.width ?? 1280}px`,
          "--tint": file.color ?? undefined,
        } as React.CSSProperties
      }
    >
      {file.stored_image ? (
        <>
          <img
            src={under ?? copyPath(file, "thumbnail")}
            alt=""
            draggable={false}
          />
          <img src={copyPath(file, "standard")} alt="" draggable={false} />
        </>
      ) : null}
      <video
        src={rawPath(file)}
        poster={file.stored_image ? copyPath(file, "standard") : undefined}
        aria-label={file.name}
        ref={playUnlessStill}
        controls
        playsInline
        preload="metadata"
        onLoadedMetadata={(event) => {
          const { videoWidth, videoHeight, duration } = event.currentTarget;
          if (videoWidth && videoHeight)
            setMeasured({ width: videoWidth, height: videoHeight });
          if (Number.isFinite(duration)) setLength(duration);
        }}
        onError={fail}
      />
    </div>
  ) : file.mime_type.startsWith("audio/") ? (
    <audio
      key={file.id}
      className="stage-audio"
      src={rawPath(file)}
      controls
      onError={fail}
      onLoadedMetadata={(event) => {
        if (Number.isFinite(event.currentTarget.duration))
          setLength(event.currentTarget.duration);
      }}
    />
  ) : isTextFile(file) ? (
    <TextStage key={file.id} file={file} />
  ) : (
    <StageNone label={extensionOf(file)} note="No preview for this file" />
  );

  const played = length ?? file.duration ?? null;
  const access = set.files.every((each) => each.visibility === file.visibility)
    ? file.visibility
    : null;
  return (
    <div
      className="viewer"
      // Not marked as modal: its menus are outside of it, and the library under
      // it is already out of reach.
      role="dialog"
      aria-label={comparing ? set.name : file.name}
      ref={panel}
      tabIndex={-1}
      data-info={info || undefined}
      data-opening={opening || undefined}
      data-strip={strip.length > 1 || undefined}
      data-sides={sides.length > 0 || hasBoth(set, "looks") || undefined}
    >
      <div className="viewer-ground" />
      <div className="viewer-bar">
        <div className="viewer-start">
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
          <h2 className="viewer-title">
            <FileName name={several ? set.name : file.name} />
          </h2>
        </div>
        <div className="viewer-middle">
          {sides.length > 0 ? (
            <div
              className="segments"
              role="group"
              aria-label="Before and after"
            >
              {sides.map((each) => (
                <button
                  key={each}
                  type="button"
                  className="segment steady"
                  data-text={SIDES[each]}
                  aria-pressed={each === side}
                  onMouseDown={keepFocus}
                  onClick={() => show(each)}
                >
                  {SIDES[each]}
                </button>
              ))}
            </div>
          ) : null}
          {hasBoth(set, "looks") ? (
            <div
              className="segments viewer-looks"
              role="group"
              aria-label="Look"
            >
              {(["light", "dark"] as const).map((each) => (
                <button
                  key={each}
                  type="button"
                  className="segment"
                  aria-label={each === "light" ? "Light" : "Dark"}
                  aria-pressed={each === look}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    setChosen(each);
                    onGo(pick(set, age, each).id);
                  }}
                >
                  <Icon name={each === "light" ? "sun" : "moon"} />
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div className="viewer-end">
          <a
            className="icon-button"
            href={rawPath(file)}
            download={file.name}
            aria-label="Download"
            title="Download"
          >
            <Icon name="download" />
          </a>
          <button
            type="button"
            className="icon-button"
            aria-label="Details"
            title="Details"
            aria-pressed={info}
            onClick={() => onInfo(!info)}
          >
            <Icon name="info" />
          </button>
          <button
            type="button"
            className="icon-button viewer-more"
            aria-label="More"
            aria-haspopup="menu"
            onClick={(event) => onMore(anchorTo(event.currentTarget, "end"))}
          >
            <MoreIcon />
          </button>
          <button
            type="button"
            className="button button-primary steady"
            data-text="Copy link"
            onClick={() => void copy()}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
          <span className="visually-hidden" role="status">
            {copied ? "Link copied" : ""}
          </span>
        </div>
      </div>
      <div
        ref={stageBox}
        className="stage"
        data-zoomed={zoomed || undefined}
        onTouchStart={(event) => {
          const first = event.touches[0];
          touch.current =
            event.touches.length === 1 && first && !zoomed
              ? { x: first.clientX, y: first.clientY }
              : null;
        }}
        onTouchEnd={(event) => {
          const start = touch.current;
          const last = event.changedTouches[0];
          touch.current = null;
          if (!start || !last) return;
          const across = last.clientX - start.x;
          if (
            Math.abs(across) < 60 ||
            Math.abs(last.clientY - start.y) > Math.abs(across) / 2
          )
            return;
          const target = across < 0 ? next : previous;
          if (target) goTo(target);
        }}
      >
        {stage}
      </div>
      {previous ? (
        <button
          type="button"
          className="icon-button viewer-previous"
          aria-label="Previous file"
          onClick={() => goTo(previous)}
        >
          <Icon name="back" />
        </button>
      ) : null}
      {next ? (
        <button
          type="button"
          className="icon-button viewer-next"
          aria-label="Next file"
          onClick={() => goTo(next)}
        >
          <Icon name="forward" />
        </button>
      ) : null}
      {strip.length > 1 ? (
        <div className="viewer-strip" ref={strips}>
          <div>
            {strip.map((each) => {
              const shown = usual(each);
              return (
                <button
                  key={each.key}
                  type="button"
                  className="strip-picture"
                  aria-label={each.name}
                  title={each.name}
                  aria-current={each.key === set.key ? "true" : undefined}
                  onClick={() => goTo(each)}
                >
                  {shown.stored_image ? (
                    <Picture file={shown} width={92} eager={false} />
                  ) : (
                    <span className="row-format">{extensionOf(shown)}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      {info ? (
        <div className="viewer-shade" onClick={() => onInfo(false)} />
      ) : null}
      {info ? (
        <section className="viewer-panel" aria-label="File details">
          <button
            type="button"
            className="icon-button viewer-panel-close"
            aria-label="Close details"
            onClick={() => onInfo(false)}
          >
            <Icon name="close" />
          </button>
          <div>
            <h3 className="viewer-name" dir="auto">
              {file.name}
            </h3>
            {several ? (
              <p className="muted">
                {`${set.files.indexOf(file) + 1} of ${set.files.length} files`}
              </p>
            ) : null}
          </div>
          <div className="field">
            <span className="label" id="viewer-access">
              {several
                ? `Who can open the ${set.files.length} files`
                : "Who can open it"}
            </span>
            {canManage ? (
              <Segments
                labelledBy="viewer-access"
                options={ACCESS_ORDER.map((value) => ({
                  value,
                  label: ACCESS[value].short,
                  title: accessPhrase(value, isOwner),
                }))}
                value={access}
                onChange={onAccess}
              />
            ) : (
              <p>{accessPhrase(file.visibility, isOwner)}</p>
            )}
          </div>
          {canManage || file.tags.length > 0 ? (
            <div className="field">
              <span className="label">Tags</span>
              <ul className="chips">
                {file.tags.map((tag) => (
                  <li key={tag} className="chip">
                    <span className="side-item-text">{tag}</span>
                    {canManage ? (
                      <button
                        type="button"
                        aria-label={`Remove tag ${tag}`}
                        onClick={() => {
                          onTag("remove", tag);
                          addTag.current?.focus();
                        }}
                      >
                        <Icon name="close" size={14} />
                      </button>
                    ) : null}
                  </li>
                ))}
                {canManage ? (
                  <li>
                    <button
                      ref={addTag}
                      type="button"
                      className="chip chip-add"
                      aria-label="Add tag"
                      title="Add tag"
                      onClick={(event) => {
                        // Under the button, but as wide as the panel's contents.
                        const { top, bottom } =
                          event.currentTarget.getBoundingClientRect();
                        const { left, right } = event.currentTarget
                          .closest(".chips")!
                          .getBoundingClientRect();
                        setPicker({
                          kind: "box",
                          rect: { left, right, top, bottom },
                          fill: true,
                        });
                      }}
                    >
                      <Icon name="plus" size={18} />
                    </button>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}
          <dl className="facts">
            <dt>Size</dt>
            <dd>{formatSize(file.size)}</dd>
            {(kind === "image" || kind === "video") && (original || !failed) ? (
              <>
                <dt>Dimensions</dt>
                <dd>
                  {original
                    ? `${original.width} × ${original.height}`
                    : "\u00a0"}
                </dd>
              </>
            ) : null}
            {!failed &&
            (kind === "video" || file.mime_type.startsWith("audio/")) ? (
              <>
                <dt>Length</dt>
                <dd>{played === null ? "\u00a0" : lengthLabel(played)}</dd>
              </>
            ) : null}
            <dt>Uploaded</dt>
            <dd>{timeLabel(file.created_at, clock)}</dd>
            {ownerName ? (
              <>
                <dt>By</dt>
                <dd>{ownerName}</dd>
              </>
            ) : null}
          </dl>
        </section>
      ) : null}
      {picker ? (
        <Menu
          label="Tags"
          role="dialog"
          anchor={picker}
          onClose={() => setPicker(null)}
          className="menu-tags"
        >
          <TagPicker files={set.files} tags={tags} onChange={onTag} />
        </Menu>
      ) : null}
    </div>
  );
}
