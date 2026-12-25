"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  ACCESS,
  ACCESS_ORDER,
  accessPhrase,
  extensionOf,
} from "@/lib/file-view";
import { formatSize } from "@/lib/format";
import type { TagSummary, Visibility } from "@/lib/types";
import type { UploadQueue, UploadRequest } from "@/lib/uploads";
import { Dialog } from "@/ui/Dialog";
import { Icon } from "@/ui/icons";
import { Segments } from "@/ui/Segments";

import { FileName } from "./FileName";
import { findTags, tagProblem } from "./TagPicker";

/** Draws the chosen picture itself. Nothing leaves the browser for it. */
function LocalPicture({ file }: { file: File }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (!file.type.startsWith("image/") || !("createImageBitmap" in window))
      return;
    let live = true;
    createImageBitmap(file, { resizeWidth: 162, resizeQuality: "medium" })
      .then((bitmap) => {
        const target = canvas.current;
        if (live && target) {
          target.width = bitmap.width;
          target.height = bitmap.height;
          target.getContext("2d")?.drawImage(bitmap, 0, 0);
          setDrawn(true);
        }
        bitmap.close();
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [file]);
  return (
    <span className="upload-picture" aria-hidden="true">
      <canvas ref={canvas} />
      {drawn ? null : extensionOf({ name: file.name, mime_type: file.type })}
    </span>
  );
}

interface Draft extends UploadRequest {
  key: number;
}

export function UploadSheet({
  files,
  tag,
  tags,
  onClose,
  onUpload,
}: {
  /** Grows when more are dropped while this is open. */
  files: File[];
  /** The tag being looked at, which new files most likely belong to. */
  tag: string | null;
  tags: TagSummary[];
  onClose: () => void;
  onUpload: (
    requests: UploadRequest[],
    tags: string[],
    visibility: Visibility,
  ) => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>(() =>
    files.map((file, key) => ({ key, file, name: file.name })),
  );
  const taken = useRef(files.length);
  useEffect(() => {
    const start = taken.current;
    taken.current = files.length;
    if (files.length > start)
      setDrafts((current) => [
        ...current,
        ...files
          .slice(start)
          .map((file, at) => ({ key: start + at, file, name: file.name })),
      ]);
  }, [files]);
  const [chosen, setChosen] = useState<string[]>(tag ? [tag] : []);
  const [text, setText] = useState("");
  const [visibility, setVisibility] = useState<Visibility>("public");
  const total = drafts.reduce((sum, draft) => sum + draft.file.size, 0);
  const typed = text.trim();
  const problem = typed ? tagProblem(typed) : null;
  const has = (name: string) =>
    chosen.some(
      (value) =>
        value.toLocaleLowerCase("en-US") === name.toLocaleLowerCase("en-US"),
    );
  const suggestions = typed
    ? findTags(tags, typed)
        .filter((each) => !has(each.name))
        .slice(0, 5)
    : [];
  const addTag = (name: string) => {
    const known = tags.find(
      (each) =>
        each.name.toLocaleLowerCase("en-US") ===
        name.toLocaleLowerCase("en-US"),
    );
    if (!has(name)) setChosen([...chosen, known?.name ?? name]);
    setText("");
  };

  const ready =
    drafts.length > 0 &&
    drafts.every((draft) => draft.name.trim() !== "") &&
    !problem;

  return (
    <Dialog
      title={
        drafts.length === 1 ? "Upload 1 file" : `Upload ${drafts.length} files`
      }
      titleAdornment={<span className="dialog-hint">{formatSize(total)}</span>}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          onUpload(
            drafts.map(({ file, name }) => ({ file, name: name.trim() })),
            typed && !has(typed) ? [...chosen, typed] : chosen,
            visibility,
          );
        }}
      >
        <ul className="upload-list">
          {drafts.map((draft) => (
            <li key={draft.key} className="upload-row">
              <LocalPicture file={draft.file} />
              <input
                className="upload-name"
                aria-label={`Name for ${draft.file.name}`}
                value={draft.name}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) =>
                  setDrafts(
                    drafts.map((each) =>
                      each.key === draft.key
                        ? { ...each, name: event.target.value }
                        : each,
                    ),
                  )
                }
              />
              <span className="side-count">{formatSize(draft.file.size)}</span>
              <button
                type="button"
                className="upload-remove"
                aria-label={`Remove ${draft.file.name}`}
                onClick={() => {
                  const rest = drafts.filter((each) => each.key !== draft.key);
                  if (rest.length === 0) onClose();
                  else setDrafts(rest);
                }}
              >
                <Icon name="close" size={16} />
              </button>
            </li>
          ))}
        </ul>
        <div className="field">
          <label className="label" htmlFor="upload-tags">
            Tags
          </label>
          <div className="tag-input">
            {chosen.map((name) => (
              <span key={name} className="chip chip-raised">
                <span className="side-item-text">{name}</span>
                <button
                  type="button"
                  aria-label={`Remove tag ${name}`}
                  onClick={() =>
                    setChosen(chosen.filter((value) => value !== name))
                  }
                >
                  <Icon name="close" size={14} />
                </button>
              </span>
            ))}
            <input
              id="upload-tags"
              value={text}
              placeholder="Add tag"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={problem !== null}
              onChange={(event) => {
                const value = event.target.value;
                const name = value.replace(/,$/u, "").trim();
                if (value.endsWith(",") && name && !tagProblem(name))
                  addTag(name);
                else setText(value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && typed && !problem) {
                  event.preventDefault();
                  addTag(typed);
                } else if (event.key === "Backspace" && text === "")
                  setChosen(chosen.slice(0, -1));
              }}
            />
          </div>
          {problem ? <p className="field-error">{problem}</p> : null}
          {suggestions.length > 0 ? (
            <ul className="chips">
              {suggestions.map((each) => (
                <li key={each.name}>
                  <button
                    type="button"
                    className="chip"
                    onClick={() => addTag(each.name)}
                  >
                    <span className="side-item-text">{each.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="field">
          <span className="label" id="upload-access">
            {drafts.length === 1 ? "Who can open it" : "Who can open them"}
          </span>
          <Segments
            labelledBy="upload-access"
            options={ACCESS_ORDER.map((value) => ({
              value,
              label: ACCESS[value].short,
              title: accessPhrase(value, true),
            }))}
            value={visibility}
            onChange={setVisibility}
          />
        </div>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>
            Cancel
          </button>
          {/* Enter uploads straight away when nothing needs changing. */}
          <button
            type="submit"
            className="button button-primary"
            disabled={!ready}
            data-autofocus
          >
            Upload
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const NONE: never[] = [];

/** Progress for what is uploading, and the files that didn't make it. */
export function UploadTray({ queue }: { queue: UploadQueue }) {
  const uploads = useSyncExternalStore(
    queue.subscribe,
    queue.snapshot,
    () => NONE,
  );
  const active = queue.active;
  const failed = uploads.filter((upload) => upload.state === "failed");
  const stored = uploads.filter((upload) => upload.state === "done").length;
  const unsure = failed.filter((upload) => upload.unsure).length;
  const refused = failed.length - unsure;
  const finished = uploads.length > 0 && !active && failed.length === 0;

  useEffect(() => {
    if (!finished) return;
    const timer = setTimeout(() => queue.clear(), 2_500);
    return () => clearTimeout(timer);
  }, [finished, queue]);

  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (queue.active) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active, queue]);

  if (uploads.length === 0) return null;
  const total = uploads.reduce((sum, upload) => sum + upload.file.size, 0);
  const sent = uploads.reduce(
    (sum, upload) =>
      sum +
      (upload.state === "done" || upload.state === "failed"
        ? upload.file.size
        : Math.min(upload.sent, upload.file.size)),
    0,
  );
  const share = total === 0 ? 1 : sent / total;
  const title = active
    ? uploads.length === 1
      ? "Uploading 1 file"
      : `Uploading ${Math.min(stored + failed.length + 1, uploads.length)} of ${uploads.length}`
    : failed.length > 0
      ? [
          refused > 0 ? `${refused} of ${uploads.length} didn't upload` : null,
          unsure > 0 ? `${unsure} of ${uploads.length} not confirmed` : null,
        ]
          .filter(Boolean)
          .join(", ")
      : stored === 1
        ? "1 file uploaded"
        : `${stored} files uploaded`;
  return (
    <section className="tray" aria-label="Uploads">
      <header>
        <p className="tray-title" role="status">
          {title}
        </p>
        <button
          type="button"
          className="link-button"
          onClick={() => (active ? queue.cancel() : queue.clear())}
        >
          {active ? "Cancel" : "Dismiss"}
        </button>
      </header>
      {active ? (
        <div
          className="progress"
          role="progressbar"
          aria-label="Upload progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share * 100)}
        >
          <span style={{ transform: `scaleX(${share})` }} />
        </div>
      ) : null}
      {failed.length > 0 ? (
        <ul>
          {failed.map((upload) => (
            <li key={upload.id}>
              <div>
                <FileName name={upload.name} />
                <p className="tray-problem">{upload.problem}</p>
              </div>
              {upload.retry ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => queue.retry(upload.id)}
                >
                  Retry
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
