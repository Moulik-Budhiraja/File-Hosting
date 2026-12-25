"use client";

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { apiFetch, isApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";
import { splitHref, useHref } from "@/lib/location";
import { generateTempPassword } from "@/lib/password";
import { newRequestId, RequestIdUnavailableError } from "@/lib/request-id";
import type { PublicUser, Role } from "@/lib/types";
import { PageHead } from "./ConsoleShell";
import { Dialog } from "./Dialog";
import { Icon } from "./icons";
import { SecretOnceDialog } from "./SecretOnceDialog";
import {
  DialogText,
  Loading,
  LoadFailed,
  replaceParams,
  SearchBox,
  Segments,
  StaleToast,
  useAnswer,
  useDates,
  useNotice,
  useSearchText,
} from "./SettingsParts";

interface UsersAnswer {
  users: PublicUser[];
}

// A list this short is quicker to read than to search.
const SEARCH_FROM = 11;

const FILTERS = [
  { value: "all", label: "Everyone" },
  { value: "admins", label: "Admins" },
  { value: "members", label: "Members" },
  { value: "disabled", label: "Disabled" },
] as const;

type Filter = (typeof FILTERS)[number]["value"];

const ROLES = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
] as const;

interface SecretResult {
  username: string;
  password: string;
}

interface Conflict {
  verb: string;
  username: string;
}

type Confirm =
  | { kind: "disable"; user: PublicUser }
  | { kind: "enable"; user: PublicUser }
  | { kind: "role"; user: PublicUser; nextRole: Role }
  | { kind: "reset"; user: PublicUser };

const PHONE = "(max-width: 768px)";

function subscribeToPhone(changed: () => void): () => void {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener("change", changed);
  return () => query?.removeEventListener("change", changed);
}

/** Phones show a person in a bottom sheet, not beside the list. */
function usePhone(): boolean {
  return useSyncExternalStore(
    subscribeToPhone,
    () => window.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
}

function roleText(user: PublicUser): string {
  const role = user.role === "admin" ? "Admin" : "Member";
  return user.active ? role : `${role}, disabled`;
}

function PersonFacts({ user }: { user: PublicUser }) {
  const dates = useDates();
  const sessions = user.sessions_count ?? 0;
  const facts = [
    [
      "Last active",
      user.last_active_at ? dates.day(user.last_active_at) : "Never",
    ],
    ["Files", (user.files_count ?? 0).toLocaleString("en-US")],
    ["API keys", (user.api_keys_count ?? 0).toLocaleString("en-US")],
    ["Signed in on", `${sessions} ${sessions === 1 ? "device" : "devices"}`],
    [
      "Password changed",
      dates.day(user.password_changed_at ?? user.updated_at),
    ],
    ["Added", dates.day(user.created_at)],
  ] as const;
  return (
    <dl className="fact-list person-facts">
      {facts.map(([label, value]) => (
        <div key={label} className="fact">
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function UsersDirectory() {
  const { user: you } = useAuth();
  const dates = useDates();
  const phone = usePhone();
  const { params } = splitHref(useHref());
  const filter: Filter =
    FILTERS.find(({ value }) => value === params.get("scope"))?.value ?? "all";
  const selectedId = params.get("sel");
  const { data, error, reload, update } = useAnswer<UsersAnswer>("/api/users");
  const [search, setSearch] = useSearchText(params.get("q")?.trim() ?? "");
  const [createOpen, setCreateOpen] = useState(false);
  const [createUsername, setCreateUsername] = useState("");
  const [createRole, setCreateRole] = useState<Role>("member");
  const [createError, setCreateError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [secret, setSecret] = useState<SecretResult | null>(null);
  const [notice, setNotice] = useNotice();
  const usernameId = useId();
  const usernameErrorId = useId();
  const usernameRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  // Create errors belong to the username field: announce them, expose the
  // relationship on the input, and return focus there.
  function failCreate(message: string) {
    setCreateError(message);
    usernameRef.current?.focus();
  }

  // In-flight idempotent attempts: the opaque request id and the
  // client-generated candidate password are retained across retries so a
  // lost response can be reconciled truthfully — the server applies each
  // request id at most once and never returns the plaintext.
  const createAttemptRef = useRef<{
    requestId: string;
    password: string;
  } | null>(null);
  const resetAttemptRef = useRef<{
    userId: string;
    requestId: string;
    password: string;
  } | null>(null);

  // Definitive server rejections (4xx) mean this request id never
  // committed; ambiguous transport/5xx failures keep the attempt alive.
  function isDefinitiveRejection(error: unknown): boolean {
    return isApiError(error) && error.status < 500;
  }

  const users = useMemo(() => data?.users ?? [], [data]);
  const activeAdmins = users.filter(
    (user) => user.role === "admin" && user.active,
  );
  const lastAdminId = activeAdmins.length === 1 ? activeAdmins[0]!.id : null;
  const selected = users.find((user) => user.id === selectedId) ?? null;

  const visible = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("en-US");
    return users.filter((user) => {
      if (filter === "admins" && user.role !== "admin") return false;
      if (filter === "members" && user.role !== "member") return false;
      if (filter === "disabled" && user.active) return false;
      return !query || user.username.includes(query);
    });
  }, [users, search, filter]);

  // A link to someone who no longer exists is dropped quietly.
  const missing = selectedId !== null && data !== undefined && !selected;
  useEffect(() => {
    if (missing) replaceParams({ sel: null });
  }, [missing]);

  function closePanel() {
    // Focus goes back to the row it came from, unless it is elsewhere already.
    if (panelRef.current?.contains(document.activeElement))
      listRef.current
        ?.querySelector<HTMLElement>('[aria-expanded="true"]')
        ?.focus();
    replaceParams({ sel: null });
  }

  const besidesList = selected !== null && !phone;
  const dialogOpen =
    createOpen || confirm !== null || conflict !== null || secret !== null;
  const closePanelRef = useRef(closePanel);
  closePanelRef.current = closePanel;
  useEffect(() => {
    if (!besidesList || dialogOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented)
        closePanelRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [besidesList, dialogOpen]);

  /** Asks first, or says why the last active admin has to stay one. */
  function ask(next: Confirm) {
    setConfirmError(null);
    if (
      next.user.id === lastAdminId &&
      (next.kind === "disable" || next.kind === "role")
    ) {
      setConflict({
        verb: next.kind === "role" ? "demote" : "disable",
        username: next.user.username,
      });
      // Someone may have been promoted elsewhere since this list was read.
      void reload();
      return;
    }
    setConfirm(next);
  }

  function show(userId: string, change: Partial<PublicUser>) {
    update((answer) => ({
      users: answer.users.map((user) =>
        user.id === userId ? { ...user, ...change } : user,
      ),
    }));
  }

  async function submitCreate(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    try {
      setBusy(true);
      setCreateError(null);
      const attempt = createAttemptRef.current ?? {
        requestId: newRequestId(),
        password: generateTempPassword(),
      };
      createAttemptRef.current = attempt;
      const create = () =>
        apiFetch<{ user: PublicUser }>("/api/users", {
          method: "POST",
          body: {
            username: createUsername.trim(),
            password: attempt.password,
            role: createRole,
            request_id: attempt.requestId,
          },
        });
      let result: { user: PublicUser };
      try {
        result = await create();
      } catch (error) {
        if (isDefinitiveRejection(error)) throw error;
        // The request may have committed and only the response was lost.
        // The same request id reconciles to the same user — never a
        // duplicate — so the retained candidate password stays truthful.
        result = await create();
      }
      createAttemptRef.current = null;
      setCreateOpen(false);
      setCreateUsername("");
      setCreateRole("member");
      setSecret({
        username: result.user.username,
        password: attempt.password,
      });
      void reload();
    } catch (error) {
      if (error instanceof RequestIdUnavailableError) {
        createAttemptRef.current = null;
        failCreate(error.message);
      } else if (isApiError(error) && error.code === "username_exists") {
        createAttemptRef.current = null;
        failCreate("That username is already taken.");
      } else if (isApiError(error) && error.code === "request_id_conflict") {
        createAttemptRef.current = null;
        failCreate(
          "Another user was created. Directory reloaded. Start again.",
        );
        void reload();
      } else if (isDefinitiveRejection(error)) {
        createAttemptRef.current = null;
        failCreate(`${error instanceof Error ? error.message : "Rejected"}.`);
      } else {
        // Ambiguous: keep the attempt so a manual retry reconciles with
        // the same request id and candidate password.
        failCreate(
          "No confirmation. The user may or may not have been created. Retry or reload to check.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  // Desired-state mutation with truthful ambiguity handling: when the
  // transport fails after the server may have committed, the authoritative
  // record decides — reconciled success if the desired state is present,
  // an explicit unknown outcome otherwise. Never "nothing was changed".
  async function patchDesiredState(
    userId: string,
    body: Record<string, unknown>,
    isDesired: (user: PublicUser) => boolean,
  ): Promise<boolean> {
    try {
      await apiFetch(`/api/users/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        body,
      });
      return false;
    } catch (error) {
      if (isDefinitiveRejection(error)) throw error;
      let verified: PublicUser | undefined;
      try {
        const { users } = await apiFetch<{ users: PublicUser[] }>("/api/users");
        verified = users.find((user) => user.id === userId);
      } catch {
        verified = undefined;
      }
      if (!verified || !isDesired(verified)) throw error;
      // The desired state is confirmed on the server — reconciled.
      return true;
    }
  }

  async function runConfirm() {
    if (!confirm || busy) return;
    const target = confirm.user;
    try {
      setBusy(true);
      setConfirmError(null);
      setNotice(null);
      if (confirm.kind === "disable" || confirm.kind === "enable") {
        const active = confirm.kind === "enable";
        await patchDesiredState(
          target.id,
          { active },
          (user) => user.active === active,
        );
        show(target.id, active ? { active } : { active, sessions_count: 0 });
        setNotice(active ? "Account enabled." : "Account disabled.");
      } else if (confirm.kind === "role") {
        const nextRole = confirm.nextRole;
        await patchDesiredState(
          target.id,
          { role: nextRole },
          (user) => user.role === nextRole,
        );
        show(target.id, { role: nextRole });
        setNotice("Role changed.");
      } else {
        const attempt =
          resetAttemptRef.current?.userId === target.id
            ? resetAttemptRef.current
            : {
                userId: target.id,
                requestId: newRequestId(),
                password: generateTempPassword(),
              };
        resetAttemptRef.current = attempt;
        const reset = () =>
          apiFetch(`/api/users/${encodeURIComponent(target.id)}`, {
            method: "PATCH",
            body: { password: attempt.password, request_id: attempt.requestId },
          });
        try {
          await reset();
        } catch (error) {
          if (isDefinitiveRejection(error)) throw error;
          // The reset may have committed with a lost response. The same
          // request id applies the candidate at most once, so this retry
          // can never set a second unseen password.
          await reset();
        }
        resetAttemptRef.current = null;
        setSecret({
          username: target.username,
          password: attempt.password,
        });
      }
      setConfirm(null);
      // On a phone the sheet would cover the row and the notice about it.
      if (phone && confirm.kind !== "reset") closePanel();
      void reload();
    } catch (error) {
      if (error instanceof RequestIdUnavailableError) {
        if (confirm.kind === "reset") resetAttemptRef.current = null;
        setConfirmError(error.message);
      } else if (isApiError(error) && error.code === "last_active_admin") {
        setConfirm(null);
        setConflict({
          verb: confirm.kind === "role" ? "demote" : "disable",
          username: target.username,
        });
      } else if (isApiError(error) && error.status === 404) {
        if (confirm.kind === "reset") resetAttemptRef.current = null;
        setConfirmError("User not found. Reload the directory.");
      } else if (isDefinitiveRejection(error)) {
        if (confirm.kind === "reset") resetAttemptRef.current = null;
        setConfirmError(
          `${error instanceof Error ? error.message : "Rejected"}.`,
        );
      } else if (confirm.kind === "reset") {
        setConfirmError(
          "No confirmation. The password may or may not have changed. Retry or reload to check.",
        );
      } else {
        setConfirmError(
          "The change may or may not have applied. Refresh or retry.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  // Once shown, these stay, so using one never takes it away.
  const shown = useRef({ search: false, filter: false }).current;
  shown.search ||= search !== "" || users.length >= SEARCH_FROM;
  shown.filter ||= filter !== "all" || users.length > 1;

  const person = selected ? (
    <>
      <Segments
        label="Role"
        options={ROLES}
        value={selected.role}
        onChange={(nextRole) => ask({ kind: "role", user: selected, nextRole })}
      />
      <PersonFacts user={selected} />
      <div className="person-actions">
        <button
          type="button"
          className="button button-block"
          onClick={() => ask({ kind: "reset", user: selected })}
        >
          Reset password
        </button>
        {selected.active ? (
          <button
            type="button"
            className="button button-block button-warns"
            onClick={() => ask({ kind: "disable", user: selected })}
          >
            Disable account
          </button>
        ) : (
          <button
            type="button"
            className="button button-block"
            onClick={() => ask({ kind: "enable", user: selected })}
          >
            Enable account
          </button>
        )}
      </div>
    </>
  ) : null;
  const closeButton = (
    <button
      type="button"
      className="icon-button person-close"
      aria-label="Close"
      onClick={closePanel}
    >
      <Icon name="close" size={18} />
    </button>
  );

  return (
    <div className="page">
      <PageHead title="People">
        {shown.filter ? (
          <Segments
            className="page-filter"
            label="Show"
            options={FILTERS}
            value={filter}
            onChange={(next) =>
              replaceParams({ scope: next === "all" ? null : next })
            }
          />
        ) : null}
        {shown.search ? (
          <SearchBox
            label="Search username"
            value={search}
            onChange={setSearch}
          />
        ) : null}
        <button
          type="button"
          className="button button-primary"
          onClick={() => {
            setCreateError(null);
            createAttemptRef.current = null;
            setCreateOpen(true);
          }}
        >
          Add person
        </button>
      </PageHead>

      {!data ? (
        error ? (
          <LoadFailed onRetry={() => void reload()}>
            Couldn&apos;t load users
          </LoadFailed>
        ) : (
          <Loading />
        )
      ) : (
        <div className="people" data-panel={besidesList}>
          {visible.length === 0 ? (
            <div className="state">
              <p>No accounts match.</p>
              <button
                type="button"
                className="button"
                onClick={() => {
                  setSearch("");
                  replaceParams({ scope: null, q: null });
                }}
              >
                Clear filters
              </button>
            </div>
          ) : (
            <div className="rows" ref={listRef}>
              {/* Roles are spelled out because CSS lays the cells out, and
                browsers then stop treating them as a table. */}
              <table role="table" className="row-table people-table">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader" scope="col">
                      Name
                    </th>
                    <th role="columnheader" scope="col" className="cell-under">
                      Role
                    </th>
                    <th
                      role="columnheader"
                      scope="col"
                      className="person-files"
                    >
                      Files
                    </th>
                    <th role="columnheader" scope="col" className="person-keys">
                      Keys
                    </th>
                    <th role="columnheader" scope="col" className="person-seen">
                      Last active
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {visible.map((user) => (
                    <tr
                      key={user.id}
                      role="row"
                      data-selected={user.id === selectedId}
                      data-disabled={!user.active}
                      onClick={() =>
                        user.id === selectedId
                          ? closePanel()
                          : replaceParams({ sel: user.id })
                      }
                    >
                      <td role="cell" className="cell-name">
                        <span
                          className="avatar person-mark"
                          data-you={user.id === you.id}
                          aria-hidden="true"
                        >
                          {Array.from(user.username)[0]}
                        </span>
                        {/* Its click reaches the row, which does the work. */}
                        <button
                          type="button"
                          className="row-open"
                          title={user.username}
                          aria-expanded={user.id === selectedId}
                        >
                          {user.username}
                        </button>
                      </td>
                      <td role="cell" className="cell-under">
                        {roleText(user)}
                      </td>
                      <td role="cell" className="person-files">
                        {(user.files_count ?? 0).toLocaleString("en-US")}
                      </td>
                      <td role="cell" className="person-keys">
                        {(user.api_keys_count ?? 0).toLocaleString("en-US")}
                      </td>
                      <td role="cell" className="person-seen">
                        {user.last_active_at
                          ? dates.day(user.last_active_at)
                          : "Never"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {selected && !phone ? (
            <aside
              ref={panelRef}
              className="person-panel"
              aria-label={selected.username}
            >
              <header className="person-head">
                <h2>{selected.username}</h2>
                {closeButton}
              </header>
              {person}
            </aside>
          ) : null}
        </div>
      )}

      {selected && phone ? (
        <Dialog
          title={selected.username}
          titleAdornment={closeButton}
          onClose={closePanel}
        >
          {person}
        </Dialog>
      ) : null}

      {notice ? (
        <div className="toast" role="status">
          {notice}
        </div>
      ) : data && error ? (
        <StaleToast onRetry={() => void reload()}>
          Couldn&apos;t refresh, showing the last known people.
        </StaleToast>
      ) : null}

      {createOpen ? (
        <Dialog
          title="Add person"
          busy={busy}
          onClose={() => setCreateOpen(false)}
        >
          <form onSubmit={submitCreate} noValidate>
            <div className="field field-checked">
              <label className="label" htmlFor={usernameId}>
                Username
              </label>
              <input
                ref={usernameRef}
                id={usernameId}
                type="text"
                className="input"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={createUsername}
                aria-invalid={createError ? true : undefined}
                aria-describedby={createError ? usernameErrorId : undefined}
                onChange={(event) => {
                  setCreateUsername(event.target.value);
                  setCreateError(null);
                  // Edited intent = a new operation; drop the old attempt.
                  createAttemptRef.current = null;
                }}
              />
              {createError ? (
                <p id={usernameErrorId} className="field-error" role="alert">
                  {createError}
                </p>
              ) : null}
            </div>
            <div className="field">
              <span className="label" aria-hidden="true">
                Role
              </span>
              <Segments
                label="Role"
                options={ROLES}
                value={createRole}
                disabled={busy}
                onChange={(next) => {
                  setCreateRole(next);
                  createAttemptRef.current = null;
                }}
              />
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="button button-plain"
                disabled={busy}
                onClick={() => setCreateOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="button button-primary"
                disabled={busy}
              >
                {busy ? "Adding…" : "Add person"}
              </button>
            </div>
          </form>
        </Dialog>
      ) : null}

      {confirm ? (
        <ConfirmDialog
          confirm={confirm}
          error={confirmError}
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => void runConfirm()}
        />
      ) : null}

      {conflict ? (
        <Dialog
          title={`Can't ${conflict.verb} ${conflict.username}`}
          onClose={() => setConflict(null)}
        >
          <p>
            {conflict.username} is the last active admin. Promote another admin
            first.
          </p>
          <div className="dialog-actions">
            <button
              type="button"
              className="button"
              onClick={() => {
                // Escape hatch: land on the member list so another admin
                // can be promoted immediately.
                setConflict(null);
                setSearch("");
                replaceParams({ scope: "members", q: null, sel: null });
              }}
            >
              View members
            </button>
            <button
              type="button"
              className="button button-primary"
              onClick={() => setConflict(null)}
            >
              OK
            </button>
          </div>
        </Dialog>
      ) : null}

      {secret ? (
        <SecretOnceDialog
          title={`Password for ${secret.username}`}
          intro="Copy now. You won’t see it again. Expires in 7 days if unused."
          secret={secret.password}
          acknowledgement="I've shared or stored this password."
          onDone={() => setSecret(null)}
        />
      ) : null}
    </div>
  );
}

function ConfirmDialog({
  confirm,
  error,
  busy,
  onCancel,
  onConfirm,
}: {
  confirm: Confirm;
  error: string | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const name = confirm.user.username;
  const copy =
    confirm.kind === "disable"
      ? {
          title: `Disable ${name}?`,
          text: "Sessions and API keys stop immediately. Files stay. Re-enable any time.",
          action: "Disable account",
          doing: "Disabling…",
        }
      : confirm.kind === "enable"
        ? {
            title: `Enable ${name}?`,
            text: "Sign-in and API keys resume. Revoked sessions stay signed out.",
            action: "Enable account",
            doing: "Enabling…",
          }
        : confirm.kind === "reset"
          ? {
              title: `Reset password for ${name}?`,
              text: "Current password and sessions end. New password shown once.",
              action: "Reset password",
              doing: "Resetting…",
            }
          : confirm.nextRole === "admin"
            ? {
                title: `Make ${name} an admin?`,
                text: "Full control of every file, user and key.",
                action: "Change role",
                doing: "Changing…",
              }
            : {
                title: `Make ${name} a member?`,
                text: "Own files, keys and password.",
                action: "Change role",
                doing: "Changing…",
              };
  const danger = confirm.kind === "disable";
  return (
    <Dialog
      title={copy.title}
      tone={danger ? "danger" : "default"}
      busy={busy}
      onClose={onCancel}
    >
      <DialogText error={error}>{copy.text}</DialogText>
      <div className="dialog-actions">
        <button
          type="button"
          className="button button-plain"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          className={`button ${danger ? "button-danger" : "button-primary"}`}
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? copy.doing : copy.action}
        </button>
      </div>
    </Dialog>
  );
}
