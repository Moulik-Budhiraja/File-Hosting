"use client";

/* eslint-disable @next/next/no-img-element -- the server already stores a
   small and a large copy of every picture, so there is nothing to optimise */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { apiFetch, isApiError } from "@/lib/api";
import { timeLabel, type Clock } from "@/lib/batches";
import {
  ACCESS,
  ACCESS_ORDER,
  accessPhrase,
  extensionOf,
  isTextFile,
  largePath,
  rawPath,
  thumbnailPath,
} from "@/lib/file-view";
import { formatSize } from "@/lib/format";
import { kindOf } from "@/lib/library-query";
import type { FileMetadata, TagSummary, Visibility } from "@/lib/types";
import { FileIcon, Icon, MoreIcon } from "@/ui/icons";
import { anchorTo, Menu, type MenuAnchor } from "@/ui/Menu";
import { Segments } from "@/ui/Segments";

import { FileName } from "./FileName";
import { TagPicker } from "./TagPicker";

const TEXT_LIMIT = 256 * 1024;

interface Size {
  width: number;
  height: number;
}

function lengthLabel(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function StageNone({ label, note }: { label: string; note: string }) {
  return (
    <div className="stage-none">
      <FileIcon label={label} />
      <p>{note}</p>
    </div>
  );
}

const FAILED = "Couldn\u2019t load this file";

function playUnlessStill(video: HTMLVideoElement | null): void {
  if (!video || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // Refused when nothing was clicked yet. The controls are there for that.
  void video.play()?.catch(() => undefined);
}

/**
 * Shows the small copy already on screen, then the large one over it, so the
 * picture is there from the first frame. A click zooms to the original's own
 * pixels around the pointer.
 */
function ImageStage({
  file,
  original,
  zoomed,
  onZoom,
  onFail,
}: {
  file: FileMetadata;
  original: Size | null;
  zoomed: boolean;
  onZoom: (zoomed: boolean) => void;
  onFail: () => void;
}) {
  const frame = useRef<HTMLButtonElement>(null);
  const point = useRef({ x: 0.5, y: 0.5 });
  const stored = largePath(file);
  const [lost, setLost] = useState(false);
  const large = lost || !stored ? rawPath(file) : stored;
  const small = thumbnailPath(file);
  const [measured, setMeasured] = useState<Size | null>(null);
  const size = original ?? file.stored_image ?? measured;
  const ratio = size ? size.width / size.height : 1.5;

  useLayoutEffect(() => {
    const element = frame.current;
    const stage = element?.parentElement;
    if (!element || !stage || !zoomed) return;
    stage.scrollTo(
      element.offsetWidth * point.current.x - stage.clientWidth / 2,
      element.offsetHeight * point.current.y - stage.clientHeight / 2,
    );
  }, [zoomed]);

  return (
    <button
      ref={frame}
      type="button"
      className="stage-image"
      aria-label={zoomed ? "Zoom out" : "Zoom in"}
      style={
        {
          "--ratio": ratio,
          "--natural": size ? `${size.width}px` : "100cqw",
          "--zoom": size
            ? `max(${size.width}px / var(--density, 1), 100cqw)`
            : "200cqw",
        } as React.CSSProperties
      }
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        point.current =
          event.clientX === 0 && event.clientY === 0
            ? { x: 0.5, y: 0.5 }
            : {
                x: (event.clientX - box.left) / box.width,
                y: (event.clientY - box.top) / box.height,
              };
        onZoom(!zoomed);
      }}
    >
      {small && small !== large ? (
        <img src={small} alt="" aria-hidden="true" draggable={false} />
      ) : null}
      <img
        src={large}
        alt={file.name}
        draggable={false}
        fetchPriority="high"
        onLoad={(event) => {
          const { naturalWidth, naturalHeight } = event.currentTarget;
          if (naturalWidth && naturalHeight)
            setMeasured({ width: naturalWidth, height: naturalHeight });
        }}
        onError={() => {
          // Without its stored copy, the original may still be there.
          if (large === rawPath(file) || kindOf(file.mime_type) !== "image")
            onFail();
          else setLost(true);
        }}
      />
      {zoomed && large !== rawPath(file) ? (
        <img src={rawPath(file)} alt="" aria-hidden="true" draggable={false} />
      ) : null}
    </button>
  );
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

export interface ViewerProps {
  file: FileMetadata;
  clock: Clock;
  tags: TagSummary[];
  ownerName: string | null;
  isOwner: boolean;
  canManage: boolean;
  previous: string | null;
  next: string | null;
  /** Files likely to be opened next, fetched ahead. */
  ahead: FileMetadata[];
  onGo: (id: string) => void;
  onClose: () => void;
  onCopyLink: () => Promise<boolean>;
  onAccess: (visibility: Visibility) => void;
  onTag: (operation: "add" | "remove", tag: string) => void;
  onMore: (anchor: MenuAnchor) => void;
  /** Another layer is open on top and owns the keyboard. */
  covered: boolean;
}

export function Viewer({
  file,
  clock,
  tags,
  ownerName,
  isOwner,
  canManage,
  previous,
  next,
  ahead,
  onGo,
  onClose,
  onCopyLink,
  onAccess,
  onTag,
  onMore,
  covered,
}: ViewerProps) {
  const panel = useRef<HTMLDivElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [dimensions, setDimensions] = useState<Record<string, Size>>({});
  const [length, setLength] = useState<number | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const addTag = useRef<HTMLButtonElement>(null);
  const [picker, setPicker] = useState<MenuAnchor | null>(null);
  const kind = kindOf(file.mime_type);
  const showsImage =
    kind === "image" &&
    (thumbnailPath(file) !== null || file.size < 20 * 1024 * 1024);
  const original = file.dimensions ?? dimensions[file.id] ?? null;

  useEffect(() => {
    setZoomed(false);
    setCopied(false);
    setFailed(false);
    setLength(null);
    setPicker(null);
  }, [file.id]);

  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);

  // The list only knows the stored copy's size. The record has the original's.
  const known = original !== null;
  useEffect(() => {
    if (kind !== "image" || known) return;
    const request = new AbortController();
    apiFetch<FileMetadata>(`/api/files/${file.id}`, { signal: request.signal })
      .then((record) => {
        if (record.dimensions)
          setDimensions((current) => ({
            ...current,
            [file.id]: record.dimensions!,
          }));
      })
      .catch((error: unknown) => {
        if (isApiError(error)) return;
      });
    return () => request.abort();
  }, [file.id, kind, known]);

  // Neighbours load early, so moving to one shows it in the same frame.
  const held = useRef<HTMLImageElement[]>([]);
  useEffect(() => {
    held.current = ahead.flatMap((each) => {
      const source = largePath(each);
      if (!source) return [];
      const image = new Image();
      image.src = source;
      return [image];
    });
  }, [ahead]);

  const copy = useCallback(async () => {
    if (!(await onCopyLink())) return;
    setCopied(true);
  }, [onCopyLink]);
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
      const inMedia = target.closest("video, audio, [role=radiogroup]");
      if (event.key === "Escape") {
        event.preventDefault();
        if (zoomed) setZoomed(false);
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
        onGo(previous);
      } else if (event.key === "ArrowRight" && next && !inMedia) {
        event.preventDefault();
        onGo(next);
      } else if (
        event.key === "c" &&
        (event.metaKey || event.ctrlKey) &&
        !window.getSelection()?.toString()
      ) {
        event.preventDefault();
        void copy();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [covered, picker, previous, next, zoomed, onGo, onClose, copy]);

  const fail = () => setFailed(true);
  const stage = failed ? (
    <StageNone label={extensionOf(file)} note={FAILED} />
  ) : showsImage ? (
    <ImageStage
      key={file.id}
      file={file}
      original={original}
      zoomed={zoomed}
      onZoom={setZoomed}
      onFail={fail}
    />
  ) : kind === "video" ? (
    <video
      key={file.id}
      className="stage-video"
      src={rawPath(file)}
      poster={file.stored_image ? `/raw/${file.id}/standard` : undefined}
      ref={playUnlessStill}
      controls
      playsInline
      preload="metadata"
      style={
        {
          "--ratio": original
            ? original.width / original.height
            : file.stored_image
              ? file.stored_image.width / file.stored_image.height
              : 16 / 9,
          "--natural": `${original?.width ?? file.stored_image?.width ?? 1280}px`,
        } as React.CSSProperties
      }
      onLoadedMetadata={(event) => {
        const { videoWidth, videoHeight, duration } = event.currentTarget;
        if (videoWidth && videoHeight)
          setDimensions((current) => ({
            ...current,
            [file.id]: { width: videoWidth, height: videoHeight },
          }));
        if (Number.isFinite(duration)) setLength(duration);
      }}
      onError={fail}
    />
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
  ) : file.stored_image ? (
    <ImageStage
      key={file.id}
      file={file}
      original={null}
      zoomed={zoomed}
      onZoom={setZoomed}
      onFail={fail}
    />
  ) : (
    <StageNone label={extensionOf(file)} note="No preview for this file" />
  );

  return (
    <div
      className="viewer"
      role="dialog"
      aria-modal="true"
      aria-label={file.name}
      ref={panel}
      tabIndex={-1}
    >
      <div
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
          if (target) onGo(target);
        }}
      >
        {stage}
      </div>
      <div className="viewer-tools">
        <div className="viewer-title" aria-hidden="true">
          <FileName name={file.name} />
        </div>
        <button
          type="button"
          className="round-button viewer-close"
          aria-label="Close"
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
        {previous ? (
          <button
            type="button"
            className="round-button viewer-previous"
            aria-label="Previous file"
            onClick={() => onGo(previous)}
          >
            <Icon name="back" />
          </button>
        ) : null}
        {next ? (
          <button
            type="button"
            className="round-button viewer-next"
            aria-label="Next file"
            onClick={() => onGo(next)}
          >
            <Icon name="forward" />
          </button>
        ) : null}
      </div>
      <section className="viewer-panel" aria-label="File details">
        <h2 className="viewer-name" title={file.name} dir="auto">
          {file.name}
        </h2>
        <div className="viewer-actions">
          <button
            type="button"
            className="button button-primary"
            onClick={() => void copy()}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
          <span className="visually-hidden" role="status">
            {copied ? "Link copied" : ""}
          </span>
          <a
            className="icon-button icon-button-filled"
            href={rawPath(file)}
            download={file.name}
            aria-label="Download"
            title="Download"
          >
            <Icon name="download" />
          </a>
          <button
            type="button"
            className="icon-button icon-button-filled viewer-more"
            aria-label="More"
            aria-haspopup="menu"
            onClick={(event) => onMore(anchorTo(event.currentTarget, "end"))}
          >
            <MoreIcon />
          </button>
        </div>
        <div className="field">
          <span className="label" id="viewer-access">
            Who can open it
          </span>
          {canManage ? (
            <Segments
              labelledBy="viewer-access"
              options={ACCESS_ORDER.map((value) => ({
                value,
                label: ACCESS[value].short,
                title: accessPhrase(value, isOwner),
              }))}
              value={file.visibility}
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
                    className="link-button"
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
                    Add tag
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
                {original ? `${original.width} × ${original.height}` : "\u00a0"}
              </dd>
            </>
          ) : null}
          {!failed &&
          (kind === "video" || file.mime_type.startsWith("audio/")) ? (
            <>
              <dt>Length</dt>
              <dd>{length === null ? "\u00a0" : lengthLabel(length)}</dd>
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
      {picker ? (
        <Menu
          label="Tags"
          role="dialog"
          anchor={picker}
          onClose={() => setPicker(null)}
          className="menu-tags"
        >
          <TagPicker files={[file]} tags={tags} onChange={onTag} />
        </Menu>
      ) : null}
    </div>
  );
}
