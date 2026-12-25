"use client";

import { useId, useState } from "react";

import { recentTimeLabel, repeatsNames, type Clock } from "@/lib/batches";
import type { FileMetadata } from "@/lib/types";
import { Dialog } from "@/ui/Dialog";

import { FileName } from "./FileName";

/** Names can hold what looks like a plain space or letter but can't be typed,
 * such as the space a Mac puts before PM in a screenshot's name. */
function asTyped(name: string): string {
  return name.normalize("NFC").replace(/\s+/gu, " ").trim();
}

export function DeleteDialog({
  files,
  clock,
  onClose,
  onDelete,
}: {
  files: FileMetadata[];
  clock: Clock;
  onClose: () => void;
  /** Resolves to what went wrong, or null. */
  onDelete: () => Promise<string | null>;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useId();
  const one = files.length === 1;
  const timed = repeatsNames(files);
  const phrase = one ? files[0]!.name : String(files.length);
  const confirmed = asTyped(typed) === asTyped(phrase);
  return (
    <Dialog
      title={one ? `Delete ${phrase}?` : `Delete ${phrase} files?`}
      onClose={onClose}
      busy={busy}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !confirmed) return;
          setBusy(true);
          setProblem(null);
          void onDelete().then((result) => {
            setBusy(false);
            if (result) setProblem(result);
          });
        }}
      >
        <p>
          {one
            ? "Links to it stop working right away. This cannot be undone."
            : "Links to them stop working right away. This cannot be undone."}
        </p>
        {one ? null : (
          // Some may be out of sight, chosen from an earlier search.
          <ul className="delete-names" tabIndex={0} aria-label="Files">
            {files.map((file) => (
              <li key={file.id}>
                <FileName name={file.name} />
                {timed ? (
                  <span className="muted">
                    {recentTimeLabel(file.created_at, clock)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <div className="field">
          <label className="label" htmlFor={field}>
            Type {phrase} to confirm
          </label>
          <input
            id={field}
            data-autofocus
            className="input"
            value={typed}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={busy}
            onChange={(event) => setTyped(event.target.value)}
          />
        </div>
        {problem ? (
          <p className="field-error" role="alert">
            {problem}
          </p>
        ) : null}
        <div className="dialog-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="button button-danger"
            disabled={busy || !confirmed}
          >
            {busy ? "Deleting…" : one ? "Delete file" : "Delete files"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
