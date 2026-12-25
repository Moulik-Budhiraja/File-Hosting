"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

import { apiFetch, isApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { allKeysApiPath, keysApiPath } from "@/lib/keys-query";
import { splitHref, useHref } from "@/lib/location";
import { useResponseCache } from "@/lib/response-cache";
import {
  boundPrevCursors,
  decodePrevCursors,
  encodePrevCursors,
} from "@/lib/task-url";
import { newRequestId, RequestIdUnavailableError } from "@/lib/request-id";
import type { ApiKeyMetadata } from "@/lib/types";
import { PageHead } from "./ConsoleShell";
import { Dialog } from "./Dialog";
import { Icon } from "./icons";
import {
  Loading,
  LoadFailed,
  replaceParams,
  SearchBox,
  StaleToast,
  Tabs,
  useAnswer,
  useDates,
  useSearchText,
} from "./SettingsParts";

/** Owner and paging come only with every user's keys, which admins see. */
interface KeyRow extends ApiKeyMetadata {
  owner_username?: string;
}

interface KeysAnswer {
  api_keys: KeyRow[];
  next_cursor?: string | null;
  totals?: { total: number; active: number; pending: number };
}

// A list this short is quicker to read than to search.
const SEARCH_FROM = 11;

const OWNERS = [
  { value: "all", label: "Everyone" },
  { value: "mine", label: "Mine" },
] as const;

interface SecretState {
  keyId: string;
  name: string;
  secret: string;
  acked: boolean;
  copied: boolean;
  copyFailed: boolean;
  closeWarned: boolean;
  /** Phase-2 progress: the key is only a live credential once "active". */
  activation: "pending" | "activating" | "active" | "failed" | "rejected";
  activationError: string | null;
  canceling: boolean;
  cancellationError: string | null;
}

interface CreatedKeyResponse {
  api_key: {
    id: string;
    name?: string;
    secret: string | null;
    status?: "pending" | "active";
    pending_expires_at?: string | null;
    created?: boolean;
  };
}

export function maskKey(prefix: string, lastFour: string): string {
  return `${prefix.slice(0, 8)} ···· ${lastFour}`;
}

function sentence(message: string): string {
  return /[.!?]$/u.test(message) ? message : `${message}.`;
}

function KeyTable({
  keys,
  owners,
  busy = false,
  onRevoke,
}: {
  keys: KeyRow[];
  owners: boolean;
  busy?: boolean;
  /** Left out for keys that are already revoked. */
  onRevoke?: (key: KeyRow) => void;
}) {
  const { user } = useAuth();
  const dates = useDates();
  return (
    <div className="rows" aria-busy={busy}>
      {/* Roles are spelled out because on a phone CSS stacks the cells, and
          browsers then stop treating them as a table. */}
      <table role="table" className="row-table key-table">
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">
              Name
            </th>
            {owners ? (
              <th role="columnheader" scope="col" className="key-owner">
                Owner
              </th>
            ) : null}
            <th role="columnheader" scope="col" className="key-mask">
              Key
            </th>
            <th role="columnheader" scope="col" className="key-used">
              {onRevoke ? "Last used" : "Revoked"}
            </th>
            {onRevoke ? (
              <th role="columnheader" scope="col" className="key-action">
                <span className="visually-hidden">Actions</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {keys.map((key) => {
            // Only a list of one's own keys leaves the owner out.
            const owner = key.owner_username ?? user.username;
            return (
              <tr key={key.id} role="row">
                <td role="cell" className="cell-name" title={key.name}>
                  {key.name}
                </td>
                {owners ? (
                  <td role="cell" className="key-owner" title={owner}>
                    {owner}
                  </td>
                ) : null}
                <td role="cell" className="key-mask">
                  {maskKey(key.prefix, key.last_four)}
                </td>
                <td
                  role="cell"
                  className="key-used"
                  data-label={onRevoke ? "Last used" : "Revoked"}
                >
                  {key.revoked_at ? (
                    dates.day(key.revoked_at)
                  ) : key.status === "pending" ? (
                    <span className="key-pending">
                      Pending
                      {key.pending_expires_at
                        ? ` until ${dates.time(key.pending_expires_at)}`
                        : null}
                    </span>
                  ) : key.last_used_at ? (
                    dates.recent(key.last_used_at)
                  ) : (
                    "Never"
                  )}
                </td>
                {onRevoke ? (
                  <td role="cell" className="key-action">
                    <button
                      type="button"
                      className="link-button link-button-danger row-action"
                      onClick={() => onRevoke(key)}
                    >
                      {key.status === "pending" ? "Cancel" : "Revoke"}
                      <span className="visually-hidden"> {key.name}</span>
                    </button>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function ApiKeysView() {
  const { user, role, isAdmin } = useAuth();
  const dates = useDates();
  // Search, owner and page live in the URL (never secrets), so signing in
  // again returns to the exact same list.
  const { params } = splitHref(useHref());
  const query = params.get("q")?.trim() ?? "";
  const aggregate = isAdmin && params.get("scope") !== "mine";
  const cursor = aggregate ? params.get("cursor") : null;
  const prevCursors = decodePrevCursors(params.get("prev"));
  const path = keysApiPath(params, role);
  const cache = useResponseCache();
  const { data, error, settled, reload, update } = useAnswer<KeysAnswer>(path);
  const [search, setSearch] = useSearchText(query);
  // Null until it is clicked: open only while searching, so a match shows.
  const [revokedOpen, setRevokedOpen] = useState<boolean | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<SecretState | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<KeyRow | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  // Reauth reconcile for a pending key whose show-once dialog was
  // interrupted: only safe metadata survives — never the secret.
  const [reconcileTarget, setReconcileTarget] = useState<KeyRow | null>(null);
  const [reconcileError, setReconcileError] = useState<string | null>(null);
  const [reconcileRetryable, setReconcileRetryable] = useState(true);
  const [reconciling, setReconciling] = useState(false);
  // Selection/pending ids restored from the URL exactly once, after the
  // first list load (stale ids simply find no row and degrade).
  const restoreSelRef = useRef(params.get("sel"));
  const restorePendRef = useRef(params.get("pend"));
  // Flipped once restoration has been attempted so the URL reflect effect
  // re-runs and drops stale ids that matched no row.
  const [, setRestoreDone] = useState(false);
  const nameId = useId();
  const nameErrorId = useId();
  const nameRef = useRef<HTMLInputElement>(null);

  // Validation/server errors belong to the name field: announce them,
  // expose the relationship on the input, and return focus there.
  function failCreate(message: string) {
    setCreateError(message);
    nameRef.current?.focus();
  }

  // A restored cursor can be stale or foreign. Degrade to the first page of
  // the same task instead of an error screen or a loop.
  const badCursor =
    cursor !== null && isApiError(error) && error.code === "invalid_cursor";
  useEffect(() => {
    if (badCursor) replaceParams({ cursor: null, prev: null });
  }, [badCursor]);

  // Restore selection / pending-reconcile state once the list is loaded.
  useEffect(() => {
    if (!data || !settled) return;
    const pendId = restorePendRef.current;
    const selId = restoreSelRef.current;
    if (!pendId && !selId) return;
    restorePendRef.current = null;
    restoreSelRef.current = null;
    setRestoreDone(true);
    if (pendId) {
      const key = data.api_keys.find(
        (row) =>
          row.id === pendId && row.status === "pending" && !row.revoked_at,
      );
      if (key) {
        setReconcileError(null);
        setReconcileRetryable(true);
        setReconcileTarget(key);
        return;
      }
    }
    if (selId) {
      const key = data.api_keys.find(
        (row) => row.id === selId && !row.revoked_at,
      );
      if (key) setRevokeTarget(key);
    }
  }, [data, settled]);

  // Reflect the open dialog into the URL: only opaque key ids.
  const pendId =
    (secret && secret.activation !== "active" ? secret.keyId : null) ??
    reconcileTarget?.id ??
    restorePendRef.current;
  const selId = revokeTarget?.id ?? restoreSelRef.current;
  useEffect(() => {
    replaceParams({ sel: selId, pend: pendId });
  }, [selId, pendId]);

  // Everyone's keys stand in for "Mine" until its own answer arrives.
  const keys = useMemo(() => {
    const known = data?.api_keys ?? [];
    return aggregate || settled
      ? known
      : known.filter((key) => key.user_id === user.id);
  }, [data, aggregate, settled, user.id]);
  const totals = data?.totals ?? {
    total: keys.length,
    active: keys.filter((key) => !key.revoked_at && key.status !== "pending")
      .length,
    pending: keys.filter((key) => !key.revoked_at && key.status === "pending")
      .length,
  };

  // Aggregate rows are already searched server-side; filtering them again
  // per page would reintroduce false empties.
  const needle = aggregate ? query : search.trim();
  const visible = useMemo(() => {
    const text = needle.toLocaleLowerCase("en-US");
    return aggregate || !text
      ? keys
      : keys.filter((key) =>
          key.name.toLocaleLowerCase("en-US").includes(text),
        );
  }, [keys, aggregate, needle]);
  const current = visible.filter((key) => !key.revoked_at);
  const revoked = visible.filter((key) => key.revoked_at);
  const foldOpen = revokedOpen ?? needle !== "";

  // Once shown, these stay: a search that leaves two keys of one person must
  // not take away the search box or a column.
  const shown = useRef({ search: false, owners: false, tabs: false }).current;
  shown.search ||= search !== "" || totals.total >= SEARCH_FROM;
  shown.owners ||= keys.some(
    (key) => key.owner_username && key.owner_username !== user.username,
  );
  shown.tabs ||= isAdmin && (!aggregate || shown.owners);
  const owners = aggregate && shown.owners;

  const paged = aggregate && (prevCursors.length > 0 || !!data?.next_cursor);
  const empty = data && settled && keys.length === 0;
  const pastEnd = empty && cursor !== null;
  const noKeys = empty && cursor === null && needle === "";

  /** Asks again after a change, which the other list would not know about. */
  function refreshLists() {
    for (const other of ["/api/api-keys", allKeysApiPath("", null)])
      if (other !== path) cache.delete(other);
    return reload();
  }

  // The list as it is now known to be; the server is asked again behind it.
  function drop(id: string) {
    update((answer) => {
      const gone = answer.api_keys.find((key) => key.id === id);
      if (!gone || gone.revoked_at) return answer;
      const pending = gone.status === "pending";
      return {
        ...answer,
        api_keys: pending
          ? answer.api_keys.filter((key) => key.id !== id)
          : answer.api_keys.map((key) =>
              key.id === id
                ? { ...key, revoked_at: new Date().toISOString() }
                : key,
            ),
        totals: answer.totals && {
          total: answer.totals.total - (pending ? 1 : 0),
          active: answer.totals.active - (pending ? 0 : 1),
          pending: answer.totals.pending - (pending ? 1 : 0),
        },
      };
    });
    void refreshLists();
  }

  // Phase 2: activate only after this client has the secret in hand.
  // Idempotent server-side, so a lost activation response is retried
  // safely from the dialog.
  async function activateKey(keyId: string) {
    const mark = (
      activation: SecretState["activation"],
      activationError: string | null = null,
    ) => {
      setSecret((current) =>
        current?.keyId === keyId
          ? { ...current, activation, activationError }
          : current,
      );
    };
    mark("activating");
    try {
      await apiFetch(`/api/api-keys/${encodeURIComponent(keyId)}/activate`, {
        method: "POST",
      });
      mark("active");
      void refreshLists();
    } catch (error) {
      if (isApiError(error) && error.status < 500) {
        mark("rejected", sentence(error.message));
      } else {
        mark("failed");
      }
    }
  }

  async function submitCreate(event: React.FormEvent) {
    event.preventDefault();
    if (creating) return;
    const name = createName.trim();
    if (!name) {
      failCreate("Name the machine or job this key is for.");
      return;
    }
    try {
      setCreating(true);
      setCreateError(null);
      // Idempotency id: a lost response can be reconciled without ever
      // re-exposing the plaintext secret.
      const requestId = newRequestId();
      const create = () =>
        apiFetch<CreatedKeyResponse>("/api/api-keys", {
          method: "POST",
          body: { name, request_id: requestId },
        });
      let created: CreatedKeyResponse;
      try {
        created = await create();
      } catch (error) {
        if (isApiError(error) && error.status < 500) {
          failCreate(`${error.message}.`);
          return;
        }
        // The response was lost — the server may or may not have
        // committed. Probe with the SAME request id for a truthful answer.
        try {
          created = await create();
        } catch {
          failCreate("Request timed out. Reload to check for a pending key.");
          return;
        }
      }
      if (!created.api_key.secret) {
        // The server committed on the lost first attempt; the secret is
        // gone in transit but the key was NEVER activated.
        failCreate(
          "Secret unavailable. Cancel the pending key, then create a new one.",
        );
        void refreshLists();
        return;
      }
      setCreateOpen(false);
      setCreateName("");
      const keyId = created.api_key.id;
      const pending = created.api_key.status === "pending";
      setSecret({
        keyId,
        name,
        secret: created.api_key.secret,
        acked: false,
        copied: false,
        copyFailed: false,
        closeWarned: false,
        activation: pending ? "pending" : "active",
        activationError: null,
        canceling: false,
        cancellationError: null,
      });
      void refreshLists();
    } catch (error) {
      if (error instanceof RequestIdUnavailableError) {
        failCreate(error.message);
      } else {
        throw error;
      }
    } finally {
      setCreating(false);
    }
  }

  async function copySecret() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret.secret);
      setSecret(
        (current) => current && { ...current, copied: true, copyFailed: false },
      );
    } catch {
      setSecret((current) => current && { ...current, copyFailed: true });
    }
  }

  function closeSecret() {
    if (!secret) return;
    // The pending recovery id and the only plaintext copy stay mounted until
    // activation is definitive. A delayed/lost response can therefore never
    // turn acknowledgement, Escape, or another dismiss path into a stranded
    // non-authenticating credential.
    if (secret.activation !== "active") return;
    if (!secret.acked && !secret.closeWarned) {
      setSecret({ ...secret, closeWarned: true });
      return;
    }
    setSecret(null);
  }

  async function cancelRejectedKey() {
    if (secret?.activation !== "rejected" || secret.canceling) return;
    const keyId = secret.keyId;
    setSecret({ ...secret, canceling: true, cancellationError: null });
    try {
      await apiFetch(`/api/api-keys/${encodeURIComponent(keyId)}`, {
        method: "DELETE",
      });
      setSecret(null);
      drop(keyId);
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        setSecret(null);
        drop(keyId);
        return;
      }
      setSecret((current) =>
        current?.keyId === keyId
          ? {
              ...current,
              canceling: false,
              cancellationError:
                "Cancellation not confirmed. The pending key may or may not remain. Retry cancellation.",
            }
          : current,
      );
    }
  }

  async function confirmRevoke() {
    if (!revokeTarget || revoking) return;
    setRevoking(true);
    setRevokeError(null);
    try {
      await apiFetch(`/api/api-keys/${encodeURIComponent(revokeTarget.id)}`, {
        method: "DELETE",
      });
      setRevokeTarget(null);
      drop(revokeTarget.id);
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        setRevokeError("API key not found. It may already be revoked.");
      } else if (isApiError(error) && error.status < 500) {
        setRevokeError(`${error.message}.`);
      } else {
        // Ambiguous transport/5xx failure: the revoke may have committed.
        setRevokeError(
          revokeTarget.status === "pending"
            ? "No confirmation. The pending key may or may not be cancelled. Retry; pending keys cannot authenticate."
            : "No confirmation. The key may or may not be revoked. Retry or reload the list.",
        );
      }
    } finally {
      setRevoking(false);
    }
  }

  // Reconcile an interrupted pending key after reauth. The secret is not
  // recoverable; the user either confirms they stored it (activate) or
  // cancels the never-active row.
  async function reconcileActivate() {
    if (!reconcileTarget || reconciling) return;
    setReconciling(true);
    setReconcileError(null);
    try {
      await apiFetch(
        `/api/api-keys/${encodeURIComponent(reconcileTarget.id)}/activate`,
        { method: "POST" },
      );
      setReconcileTarget(null);
      void refreshLists();
    } catch (error) {
      if (isApiError(error) && error.status < 500) {
        setReconcileRetryable(false);
        setReconcileError(
          error.code === "pending_expired"
            ? "This pending key has expired. Cancel it and create a new one."
            : sentence(error.message),
        );
      } else {
        setReconcileRetryable(true);
        setReconcileError(
          "Activation not confirmed. The key may or may not be active. Retry or cancel the key.",
        );
      }
    } finally {
      setReconciling(false);
    }
  }

  async function reconcileCancel() {
    if (!reconcileTarget || reconciling) return;
    setReconciling(true);
    setReconcileError(null);
    try {
      await apiFetch(
        `/api/api-keys/${encodeURIComponent(reconcileTarget.id)}`,
        {
          method: "DELETE",
        },
      );
      setReconcileTarget(null);
      drop(reconcileTarget.id);
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        // Already gone (expired and pruned) — that is the desired end state.
        setReconcileTarget(null);
        drop(reconcileTarget.id);
        return;
      }
      setReconcileError(
        "The cancellation wasn't confirmed. The key may or may not remain listed. Either way a pending key never authenticates; try again.",
      );
    } finally {
      setReconciling(false);
    }
  }

  const newKey = (
    <button
      type="button"
      className="button button-primary"
      onClick={() => {
        setCreateError(null);
        setCreateOpen(true);
      }}
    >
      New key
    </button>
  );
  const goToPage = (next: string | null, prev: Array<string | null>) =>
    replaceParams({ cursor: next, prev: encodePrevCursors(prev) });

  return (
    <div className="page">
      <PageHead title="API keys">
        {shown.search ? (
          <SearchBox
            label={aggregate ? "Search key name or owner" : "Search key name"}
            value={search}
            onChange={setSearch}
          />
        ) : null}
        {newKey}
      </PageHead>

      {shown.tabs ? (
        <Tabs
          label="Key owner filter"
          options={OWNERS}
          value={aggregate ? "all" : "mine"}
          onChange={(scope) =>
            replaceParams({
              scope: scope === "mine" ? "mine" : null,
              cursor: null,
              prev: null,
            })
          }
        />
      ) : null}

      {!data || (!settled && keys.length === 0) ? (
        error && !badCursor ? (
          <LoadFailed onRetry={() => void reload()}>
            Couldn&apos;t load keys
          </LoadFailed>
        ) : (
          <Loading />
        )
      ) : pastEnd ? (
        <div className="state">
          <p className="muted" role="status">
            This page is empty. {totals.total}{" "}
            {totals.total === 1 ? "key" : "keys"} total · {totals.active} active
            {totals.pending > 0 ? ` · ${totals.pending} pending` : ""}
          </p>
          <button
            type="button"
            className="button"
            onClick={() => goToPage(null, [])}
          >
            Back to first page
          </button>
        </div>
      ) : noKeys ? (
        <p className="muted row-empty">No API keys</p>
      ) : visible.length === 0 ? (
        <p className="muted row-empty">No keys match the current filters</p>
      ) : (
        <>
          {current.length > 0 ? (
            <KeyTable
              keys={current}
              owners={owners}
              busy={!settled}
              onRevoke={(key) => {
                setRevokeError(null);
                setRevokeTarget(key);
              }}
            />
          ) : needle === "" ? (
            <p className="muted row-empty">
              {paged ? "No active keys on this page" : "No active keys"}
            </p>
          ) : null}
          {revoked.length > 0 ? (
            <section className="fold" aria-label="Revoked keys">
              <button
                type="button"
                className="fold-toggle"
                aria-expanded={foldOpen}
                onClick={() => setRevokedOpen(!foldOpen)}
              >
                <Icon name="forward" size={16} />
                {revoked.length} revoked
              </button>
              {foldOpen ? (
                <>
                  <KeyTable keys={revoked} owners={owners} busy={!settled} />
                  <p className="muted fold-note">
                    Revoked history may omit records older than 90 days or
                    beyond 20 revoked keys per user.
                  </p>
                </>
              ) : null}
            </section>
          ) : null}
          {paged ? (
            <nav className="pager" aria-label="Pages">
              <button
                type="button"
                className="button"
                disabled={prevCursors.length === 0}
                onClick={() =>
                  goToPage(prevCursors.at(-1) ?? null, prevCursors.slice(0, -1))
                }
              >
                Previous
              </button>
              <button
                type="button"
                className="button"
                disabled={!data.next_cursor}
                onClick={() =>
                  goToPage(
                    data.next_cursor ?? null,
                    boundPrevCursors([...prevCursors, cursor]),
                  )
                }
              >
                Next
              </button>
            </nav>
          ) : null}
        </>
      )}

      {data && error && !badCursor ? (
        <StaleToast onRetry={() => void reload()}>
          Couldn&apos;t refresh, showing the last known keys.
        </StaleToast>
      ) : null}

      {createOpen ? (
        <Dialog
          title="New API key"
          busy={creating}
          onClose={() => setCreateOpen(false)}
        >
          <form onSubmit={submitCreate} noValidate>
            <div className="field">
              <label className="label" htmlFor={nameId}>
                Name
              </label>
              <input
                ref={nameRef}
                id={nameId}
                type="text"
                className="input"
                autoComplete="off"
                value={createName}
                aria-invalid={createError ? true : undefined}
                aria-describedby={createError ? nameErrorId : undefined}
                onChange={(event) => {
                  setCreateName(event.target.value);
                  setCreateError(null);
                }}
              />
              {createError ? (
                <p id={nameErrorId} className="field-error" role="alert">
                  {createError}
                </p>
              ) : null}
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="button"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="button button-primary"
                disabled={creating}
              >
                {creating ? "Creating…" : "Create key"}
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}

      {secret ? (
        <Dialog
          title={`Key created: ${secret.name}`}
          busy={secret.activation === "activating" || secret.canceling}
          onClose={closeSecret}
        >
          <p>Copy now. You won’t see it again.</p>
          <div className="secret-block">
            <code className="secret-value">{secret.secret}</code>
            <button
              type="button"
              className="button"
              disabled={secret.canceling}
              onClick={() => void copySecret()}
            >
              {secret.copied ? "Copied" : "Copy"}
            </button>
          </div>
          {secret.copyFailed ? (
            <p className="field-error" role="alert">
              Copy failed. Select the key text and copy it manually.
            </p>
          ) : null}
          <label className="checkbox-row">
            <input
              type="checkbox"
              disabled={secret.canceling}
              checked={secret.acked}
              onChange={(event) => {
                const acked = event.target.checked;
                setSecret({
                  ...secret,
                  acked,
                  closeWarned: false,
                });
                if (acked && secret.activation === "pending") {
                  void activateKey(secret.keyId);
                }
              }}
            />
            I&apos;ve stored this key
          </label>
          {secret.activation === "rejected" ? (
            <p className="field-error" role="alert">
              {secret.activationError}
            </p>
          ) : secret.activation === "failed" ? (
            <p className="field-error" role="alert">
              This key may not be active, because the activation wasn&apos;t
              confirmed. It cannot authenticate until activated.
            </p>
          ) : null}
          {secret.cancellationError ? (
            <p className="field-error" role="alert">
              {secret.cancellationError}
            </p>
          ) : null}
          {secret.closeWarned && !secret.acked ? (
            <p className="field-error" role="alert">
              Confirm storage before closing.
            </p>
          ) : null}
          <div className="dialog-actions">
            <p className="muted dialog-status" role="status">
              {secret.activation === "activating"
                ? "Activating key…"
                : secret.activation === "active" && secret.acked
                  ? "Key active, ready to use"
                  : null}
            </p>
            {secret.activation === "failed" ? (
              <button
                type="button"
                className="button"
                onClick={() => void activateKey(secret.keyId)}
              >
                Retry activation
              </button>
            ) : null}
            {secret.activation === "rejected" ? (
              <button
                type="button"
                className="button button-danger"
                disabled={secret.canceling}
                onClick={() => void cancelRejectedKey()}
              >
                {secret.canceling
                  ? "Cancelling…"
                  : secret.cancellationError
                    ? "Retry cancellation"
                    : "Cancel key"}
              </button>
            ) : null}
            <button
              type="button"
              className="button button-primary"
              disabled={
                secret.canceling ||
                !secret.acked ||
                secret.activation !== "active"
              }
              onClick={closeSecret}
            >
              Done
            </button>
          </div>
        </Dialog>
      ) : null}

      {reconcileTarget ? (
        <Dialog
          title={`Pending key ${reconcileTarget.name}`}
          busy={reconciling}
          onClose={() => setReconcileTarget(null)}
        >
          <p>
            Stored it? Activate. Otherwise cancel. Pending keys cannot sign in
            and expire
            {reconcileTarget.pending_expires_at
              ? ` ${dates.exact(reconcileTarget.pending_expires_at)}`
              : ""}
            .
          </p>
          {reconcileError ? (
            <p className="field-error" role="alert">
              {reconcileError}
            </p>
          ) : null}
          <div className="dialog-actions">
            <button
              type="button"
              className="button"
              disabled={reconciling}
              onClick={() => setReconcileTarget(null)}
            >
              Close
            </button>
            <button
              type="button"
              className="button"
              disabled={reconciling}
              onClick={() => void reconcileCancel()}
            >
              Cancel key
            </button>
            {reconcileRetryable ? (
              <button
                type="button"
                className="button button-primary"
                disabled={reconciling}
                onClick={() => void reconcileActivate()}
              >
                Activate
              </button>
            ) : null}
          </div>
        </Dialog>
      ) : null}

      {revokeTarget ? (
        <Dialog
          title={
            revokeTarget.status === "pending"
              ? `Cancel pending key ${revokeTarget.name}?`
              : `Revoke ${revokeTarget.name}?`
          }
          tone="danger"
          busy={revoking}
          onClose={() => setRevokeTarget(null)}
        >
          <p>
            {revokeTarget.status === "pending"
              ? "This key is inactive. Cancelling removes it."
              : "Requests with this key fail immediately. This cannot be undone."}
          </p>
          {revokeError ? (
            <p className="field-error" role="alert">
              {revokeError}
            </p>
          ) : null}
          <div className="dialog-actions">
            <button
              type="button"
              className="button"
              disabled={revoking}
              onClick={() => setRevokeTarget(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button button-danger"
              disabled={revoking}
              onClick={() => void confirmRevoke()}
            >
              {revokeTarget.status === "pending"
                ? revoking
                  ? "Cancelling…"
                  : "Cancel key"
                : revoking
                  ? "Revoking…"
                  : "Revoke key"}
            </button>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
