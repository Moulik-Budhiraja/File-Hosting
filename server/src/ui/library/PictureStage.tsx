"use client";

/* eslint-disable @next/next/no-img-element -- the server already stores
   several sizes of every picture, so there is nothing to optimise */

import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";

import { copyPath, largePath, rawPath, thumbnailPath } from "@/lib/file-view";
import { kindOf } from "@/lib/library-query";
import type { FileMetadata } from "@/lib/types";

export interface Size {
  width: number;
  height: number;
}

/** The copy that is on the page already, the large one over it, and the
 * original over both while zoomed in. */
function Layer({
  file,
  under,
  zoomed,
  label,
  onSize,
  onFail,
}: {
  file: FileMetadata;
  /** Where that first one is, if not the smallest that every strip has. */
  under?: string | null;
  zoomed: boolean;
  label: string;
  onSize?: (size: Size) => void;
  onFail: () => void;
}) {
  const original = rawPath(file);
  const stored = largePath(file);
  const [lost, setLost] = useState(false);
  const large = lost || !stored ? original : stored;
  const small =
    under ?? (file.stored_image ? copyPath(file, "thumbnail") : null);
  return (
    <>
      {small && small !== large ? (
        <img src={small} alt="" aria-hidden="true" draggable={false} />
      ) : null}
      <img
        src={large}
        alt={label}
        draggable={false}
        fetchPriority="high"
        onLoad={(event) => {
          const { naturalWidth, naturalHeight } = event.currentTarget;
          if (naturalWidth && naturalHeight)
            onSize?.({ width: naturalWidth, height: naturalHeight });
        }}
        onError={() => {
          // Without its stored copy, the original may still be there.
          if (large === original || kindOf(file.mime_type) !== "image")
            onFail();
          else setLost(true);
        }}
      />
      {zoomed && large !== original ? (
        <img src={original} alt="" aria-hidden="true" draggable={false} />
      ) : null}
    </>
  );
}

/** Movement up to this many pixels is still a click. */
const STILL = 3;
/** Lets a right click through to what is under an element. */
function stepAside(element: HTMLElement): void {
  element.style.pointerEvents = "none";
  const back = () => {
    clearTimeout(timer);
    document.removeEventListener("contextmenu", soon);
    element.style.pointerEvents = "";
  };
  const soon = () => setTimeout(back);
  const timer = setTimeout(back, 1_000);
  document.addEventListener("contextmenu", soon);
}

/** How close to the line a finger can take hold of it. */
const REACH = 36;
const DOUBLE_TAP_MS = 350;
/** A picture of a whole page would be a sliver if all of it had to fit. */
const TALL = 0.4;

/**
 * A picture, or two of the same thing with a line between them. Both lie in
 * one frame, so zooming in, which goes to the original's own pixels around
 * the pointer, always shows the same place in each.
 */
export function PictureStage({
  ref,
  file,
  before,
  under,
  shared,
  at,
  comparing,
  zoomed,
  original,
  onAt,
  onZoom,
  onFail,
}: {
  ref: React.Ref<HTMLDivElement>;
  /** The one underneath: the newer of two, or the only one. */
  file: FileMetadata;
  before: FileMetadata | null;
  /** What its tile showed, which is here already. */
  under: string | null;
  /** The shape that holds both, when one of the two is taller. */
  shared: number | null;
  /** How much of the frame shows the one from before, in percent. */
  at: number;
  comparing: boolean;
  zoomed: boolean;
  original: Size | null;
  onAt: (at: number) => void;
  onZoom: (zoomed: boolean) => void;
  onFail: () => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => frame.current!, []);
  const point = useRef({ x: 0.5, y: 0.5 });
  const drag = useRef<{
    x: number;
    y: number;
    /** From the middle of the handle, when it was taken by that. */
    grip: number;
    held: boolean;
    moved: boolean;
    at: number;
  } | null>(null);
  const moved = useRef(false);
  /** When it was last zoomed into, or 0 for not yet. */
  const zoomedAt = useRef(0);
  const [measured, setMeasured] = useState<Size | null>(null);
  const size = original ?? file.stored_image ?? measured;
  const ratio = shared ?? (size ? size.width / size.height : 1.5);

  useLayoutEffect(() => {
    // The one before it can have been scrolled.
    frame.current?.parentElement?.scrollTo(0, 0);
  }, []);

  useLayoutEffect(() => {
    const element = frame.current;
    const stage = element?.parentElement;
    if (!element || !stage || !zoomed) return;
    stage.scrollTo(
      element.offsetWidth * point.current.x - stage.clientWidth / 2,
      element.offsetHeight * point.current.y - stage.clientHeight / 2,
    );
  }, [zoomed]);

  const letGo = () => {
    drag.current = null;
    delete frame.current?.dataset.dragging;
  };
  // Another side can be chosen with the keyboard while the line is held.
  useLayoutEffect(() => {
    if (!comparing) letGo();
  }, [comparing]);
  /** It was the page that moved, or a second finger that zooms it. */
  const cancel = () => {
    if (drag.current) frame.current?.style.setProperty("--at", `${at}%`);
    moved.current = drag.current?.moved ?? false;
    letGo();
  };
  const start = (event: React.PointerEvent) => {
    moved.current = false;
    if (event.pointerType === "touch" && !event.isPrimary) return cancel();
    if (!comparing || event.button !== 0) return;
    // A mouse takes the line from anywhere. A finger has to take hold of it,
    // as it also goes on to the next file and moves around while zoomed in.
    const held = event.currentTarget.getAttribute("role") === "slider";
    const box = frame.current!.getBoundingClientRect();
    const grip = event.clientX - box.left - (box.width * at) / 100;
    if (event.pointerType === "touch" && !held)
      if (zoomed || Math.abs(grip) > REACH) return;
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      grip: held ? grip : 0,
      held,
      moved: false,
      at,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: React.PointerEvent) => {
    const { current } = drag;
    const element = frame.current;
    if (!current || !element) return;
    if (!current.moved) {
      const across = Math.abs(event.clientX - current.x);
      const along = Math.abs(event.clientY - current.y);
      // A finger that scrolls moves a little to the side as well.
      const scrolls =
        !current.held && event.pointerType === "touch" && along >= across;
      if (across <= STILL || scrolls) return;
    }
    current.moved = true;
    moved.current = true;
    const box = element.getBoundingClientRect();
    const share = ((event.clientX - current.grip - box.left) / box.width) * 100;
    current.at = Math.min(100, Math.max(0, share));
    // Straight to the page. Drawing it all again could not keep up.
    element.dataset.dragging = "";
    element.style.setProperty("--at", `${current.at}%`);
  };
  const end = () => {
    const { current } = drag;
    letGo();
    if (current?.moved) onAt(current.at);
  };
  const dragging = {
    onPointerDown: start,
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: cancel,
  };

  return (
    <div
      ref={frame}
      className="stage-frame"
      data-pair={before ? "" : undefined}
      data-compare={comparing || undefined}
      data-shared={shared !== null || undefined}
      data-tall={ratio < TALL || undefined}
      // Moving the line is not a swipe to another file.
      onTouchStart={(event) => {
        if (drag.current) event.stopPropagation();
      }}
      style={
        {
          "--ratio": ratio,
          "--natural": size ? `${size.width}px` : "100cqw",
          "--zoom": size
            ? `max(${size.width}px / var(--density, 1), 100cqw)`
            : "200cqw",
          "--at": `${at}%`,
          "--tint": file.color ?? undefined,
        } as React.CSSProperties
      }
    >
      <Layer
        key={file.id}
        file={file}
        under={under}
        zoomed={zoomed}
        label={at === 100 ? "" : file.name}
        onSize={setMeasured}
        onFail={onFail}
      />
      {before ? (
        <span className="stage-before">
          <Layer
            key={before.id}
            file={before}
            zoomed={zoomed}
            label={at === 0 ? "" : before.name}
            onFail={onFail}
          />
        </span>
      ) : null}
      <button
        type="button"
        className="stage-zoom"
        aria-label={zoomed ? "Zoom out" : "Zoom in"}
        {...dragging}
        onPointerDown={(event) => {
          // The browser's own menu is for the picture under this.
          if (event.button === 2) stepAside(event.currentTarget);
          start(event);
        }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          const dragged = moved.current;
          moved.current = false;
          // Nor was the second click of the double click that opened this.
          if (dragged || (event.detail > 1 && !zoomed && !zoomedAt.current))
            return;
          // The second tap of a double tap wants what the first one did.
          if (zoomed && event.timeStamp - zoomedAt.current < DOUBLE_TAP_MS)
            return;
          zoomedAt.current = event.timeStamp;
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
      />
      {comparing ? (
        <>
          <span className="stage-side" data-side="before">
            Before
          </span>
          <span className="stage-side" data-side="after">
            After
          </span>
          <span className="stage-line">
            <span
              className="stage-handle"
              role="slider"
              tabIndex={0}
              aria-label="How much of the picture is from before"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(at)}
              aria-valuetext={`${Math.round(at)}%`}
              // Keeps the arrow keys for moving between files, unless a
              // keyboard came here.
              onMouseDown={(event) => event.preventDefault()}
              {...dragging}
              onKeyDown={(event) => {
                const step =
                  event.key === "ArrowLeft"
                    ? -4
                    : event.key === "ArrowRight"
                      ? 4
                      : 0;
                if (step === 0) return;
                event.preventDefault();
                event.stopPropagation();
                onAt(Math.min(100, Math.max(0, at + step)));
              }}
            >
              <svg
                width="22"
                height="16"
                viewBox="0 0 22 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M7 3L2.5 8 7 13M15 3l4.5 5-4.5 5" />
              </svg>
            </span>
          </span>
        </>
      ) : null}
    </div>
  );
}

/**
 * Before and after next to each other, for a page that got longer or shorter.
 * Laid over each other, everything past the first difference would be of two
 * places at once. Both scroll as one.
 */
export function PairStage({
  ref,
  before,
  after,
  under,
  zoomed,
  originals,
  onZoom,
  onFail,
}: {
  /** Gets the one its tile showed. */
  ref: React.Ref<HTMLDivElement>;
  before: FileMetadata;
  after: FileMetadata;
  under: string | null;
  zoomed: boolean;
  /** How large each really is, once that is known. */
  originals: Array<Size | null>;
  onZoom: (zoomed: boolean) => void;
  onFail: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  /** What was clicked last to zoom in or out, and in which of the two. */
  const point = useRef<{ side: number; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const stage = box.current?.parentElement;
    if (!stage) return;
    // The one before it can have been scrolled.
    if (!point.current) {
      stage.scrollTo(0, 0);
      return;
    }
    const { side, x, y } = point.current;
    const frame =
      box.current!.querySelectorAll<HTMLElement>(".stage-frame")[side]!;
    stage.scrollTo(
      frame.offsetLeft + frame.offsetWidth * x - stage.clientWidth / 2,
      frame.offsetTop + frame.offsetHeight * y - stage.clientHeight / 2,
    );
  }, [zoomed]);
  const sizes = [before, after].map((file) => file.stored_image!);
  const ratios = sizes.map(({ width, height }) => width / height);
  const least = Math.min(...ratios);
  return (
    <div
      ref={box}
      className="stage-pair"
      data-tall={least < TALL || undefined}
      style={{ "--ratio": least } as React.CSSProperties}
    >
      {[before, after].map((file, at) => (
        <figure key={file.id}>
          <figcaption>{at === 0 ? "Before" : "After"}</figcaption>
          <div
            ref={at === 0 ? undefined : ref}
            className="stage-frame"
            style={
              {
                "--ratio": ratios[at],
                "--natural": `${(originals[at] ?? sizes[at]!).width}px`,
                "--tint": file.color ?? undefined,
              } as React.CSSProperties
            }
          >
            <Layer
              file={file}
              under={at === 0 ? null : under}
              zoomed={zoomed}
              label={file.name}
              onFail={onFail}
            />
            <button
              type="button"
              className="stage-zoom"
              aria-label={zoomed ? "Zoom out" : "Zoom in"}
              onPointerDown={(event) => {
                if (event.button === 2) stepAside(event.currentTarget);
              }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                // See the same check for a single picture.
                if (event.detail > 1) return;
                const place = event.currentTarget.getBoundingClientRect();
                const pointed = event.clientX !== 0 || event.clientY !== 0;
                point.current = {
                  side: at,
                  x: pointed ? (event.clientX - place.left) / place.width : 0.5,
                  y: pointed ? (event.clientY - place.top) / place.height : 0,
                };
                onZoom(!zoomed);
              }}
            />
          </div>
        </figure>
      ))}
    </div>
  );
}

/** Whether there is a picture worth showing at all. */
export function showsPicture(file: FileMetadata): boolean {
  return (
    kindOf(file.mime_type) === "image" &&
    (thumbnailPath(file) !== null || file.size < 20 * 1024 * 1024)
  );
}
