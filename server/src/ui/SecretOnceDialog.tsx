"use client";

import { useState } from "react";

import { Dialog } from "./Dialog";

interface SecretOnceDialogProps {
  title: string;
  intro: string;
  secret: string;
  acknowledgement: string;
  onDone: () => void;
}

// Shows a freshly created secret exactly once. Dismissal requires the
// explicit acknowledgement, or a second Escape after a discard warning.
export function SecretOnceDialog({
  title,
  intro,
  secret,
  acknowledgement,
  onDone,
}: SecretOnceDialogProps) {
  const [acked, setAcked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [closeWarned, setCloseWarned] = useState(false);

  function close() {
    if (!acked && !closeWarned) {
      setCloseWarned(true);
      return;
    }
    onDone();
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopyFailed(true);
      // The newest message is the one to read. Escape warns again after it.
      setCloseWarned(false);
    }
  }

  return (
    <Dialog title={title} onClose={close}>
      <p>{intro}</p>
      <div className="secret-block">
        <code className="secret-value">{secret}</code>
        <button type="button" className="button" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={acked}
          onChange={(event) => {
            setAcked(event.target.checked);
            setCopyFailed(false);
            setCloseWarned(false);
          }}
        />
        {acknowledgement}
      </label>
      <div className="dialog-actions">
        <div className="dialog-status">
          {closeWarned && !acked ? (
            <p className="field-error" role="alert">
              Confirm storage before closing.
            </p>
          ) : copyFailed ? (
            <p className="field-error" role="alert">
              Copy failed. Select the value and copy it manually.
            </p>
          ) : null}
        </div>
        <button
          type="button"
          className="button button-primary"
          disabled={!acked}
          onClick={onDone}
        >
          Done
        </button>
      </div>
    </Dialog>
  );
}
