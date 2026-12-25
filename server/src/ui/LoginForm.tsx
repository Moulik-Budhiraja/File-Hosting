"use client";

import { useEffect, useId, useRef, useState } from "react";

import { apiFetch, isApiError } from "@/lib/api";
import { isNewHere, markSessionActive, withoutTask } from "@/lib/auth-context";
import { page } from "@/lib/location";
import { sanitizeNextPath } from "@/lib/next-path";
import { safeStorageGet, safeStorageSet } from "@/lib/safe-storage";
import { publishSessionChange } from "@/lib/session-signal";
import type { PublicUser } from "@/lib/types";

const LAST_USERNAME_KEY = "fs.last-username";

// onSuccess may be invoked with no expiry when a lost login response is
// reconciled through /api/auth/me (the expiry is not re-derivable there).

export type LoginNotice = "session-expired";

interface LoginFormProps {
  onSuccess: (user: PublicUser, expiresAt?: string) => void;
  notice?: LoginNotice;
  /** Work was cut off when the last session ended. */
  unsaved?: boolean;
  initialUsername?: string;
}

type LoginState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "invalid" }
  | { kind: "throttled"; edited: boolean; until: number | null }
  | { kind: "disabled" }
  | { kind: "temp-expired" }
  | { kind: "server-error"; status: number }
  // Transport failed and the authoritative /api/auth/me probe confirmed
  // there is no session: not signed in (yet), retry freely.
  | { kind: "not-signed-in" }
  // The probe responded definitively with another cookie-backed identity.
  | { kind: "different-session"; username: string }
  // Transport failed and the probe could not confirm either way. The
  // cause keeps the copy truthful: a delivered non-401 probe error means
  // the server answered; only a dead transport means it didn't respond.
  | { kind: "unknown"; cause: "server-error" | "unreachable" };

export function LoginForm({
  onSuccess,
  notice,
  unsaved = false,
  initialUsername = "",
}: LoginFormProps) {
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [state, setState] = useState<LoginState>({ kind: "idle" });
  const [clock, setClock] = useState(() => Date.now());
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const usernameId = useId();
  const passwordId = useId();
  const errorId = useId();

  // The form arrives as HTML, so a person or a password manager can fill it
  // in before this script runs. Take over what is already there.
  useEffect(() => {
    const typed = usernameRef.current?.value;
    if (typed) setUsername(typed);
    if (passwordRef.current?.value) setPassword(passwordRef.current.value);
  }, []);

  // The remembered name is only known in the browser, after that first HTML.
  useEffect(() => {
    if (initialUsername) setUsername((typed) => typed || initialUsername);
  }, [initialUsername]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (state.kind === "submitting") return;
    if (
      state.kind === "throttled" &&
      !state.edited &&
      (state.until === null || state.until > Date.now())
    )
      return;
    setState({ kind: "submitting" });
    try {
      const result = await apiFetch<{
        user: PublicUser;
        expires_at: string;
      }>("/api/auth/login", {
        method: "POST",
        body: { username, password },
        skipUnauthorizedHandler: true,
        whoever: true,
      });
      onSuccess(result.user, result.expires_at);
    } catch (error) {
      if (isApiError(error) && error.status === 429) {
        const seconds = error.retryAfterSeconds;
        const now = Date.now();
        setClock(now);
        setState({
          kind: "throttled",
          edited: false,
          until: seconds === null ? null : now + seconds * 1000,
        });
        setPassword("");
        passwordRef.current?.focus();
      } else if (isApiError(error) && error.code === "account_disabled") {
        setState({ kind: "disabled" });
        setPassword("");
        passwordRef.current?.focus();
      } else if (
        isApiError(error) &&
        error.code === "temporary_password_expired"
      ) {
        setState({ kind: "temp-expired" });
        setPassword("");
        passwordRef.current?.focus();
      } else if (isApiError(error) && error.status === 401) {
        setState({ kind: "invalid" });
        setPassword("");
        passwordRef.current?.focus();
      } else if (isApiError(error)) {
        // A delivered error status is definitive for the client: no
        // session cookie was applied with it.
        setState({ kind: "server-error", status: error.status });
        setPassword("");
        passwordRef.current?.focus();
      } else {
        // A transport failure is ambiguous: the login may have committed
        // with only the response lost (the session cookie can arrive even
        // when the body does not). Ask the authoritative session endpoint
        // instead of guessing.
        setState(await reconcileAmbiguousLogin(username));
        setPassword("");
        passwordRef.current?.focus();
      }
    }
  }

  // Returns the truthful state after an ambiguous login failure. When the
  // server confirms a session for the intended user, sign-in completes
  // through the normal success path (session signal + safe next
  // navigation happen in onSuccess).
  async function reconcileAmbiguousLogin(
    intendedUsername: string,
  ): Promise<LoginState> {
    const intended = intendedUsername.trim().toLocaleLowerCase("en-US");
    try {
      const me = await apiFetch<{ user: PublicUser | null }>("/api/auth/me", {
        skipUnauthorizedHandler: true,
        whoever: true,
      });
      if (me.user?.username.toLocaleLowerCase("en-US") === intended) {
        onSuccess(me.user, undefined);
        return { kind: "idle" };
      }
      // A session for a different identity (or a legacy credential) is
      // not the sign-in the user asked for.
      return me.user
        ? { kind: "different-session", username: me.user.username }
        : { kind: "not-signed-in" };
    } catch (error) {
      if (isApiError(error) && error.status === 401) {
        return { kind: "not-signed-in" };
      }
      return {
        kind: "unknown",
        cause: isApiError(error) ? "server-error" : "unreachable",
      };
    }
  }

  const throttled = state.kind === "throttled";
  const secondsRemaining =
    throttled && state.until !== null
      ? Math.max(0, Math.ceil((state.until - clock) / 1000))
      : null;
  const locked =
    throttled &&
    !state.edited &&
    (secondsRemaining === null || secondsRemaining > 0);

  useEffect(() => {
    if (!locked) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [locked]);

  function markEdited() {
    if (throttled && !state.edited) setState({ ...state, edited: true });
  }

  return (
    // Posting keeps a password out of the address bar if the form is sent
    // before this script has taken over.
    <form
      className="stacked-form login-form"
      method="post"
      onSubmit={submit}
      noValidate
    >
      <h1>Sign in</h1>
      {notice === "session-expired" ? (
        <p role="status">Session expired.</p>
      ) : null}
      {unsaved ? (
        <p role="status">Some changes or uploads may not have been saved.</p>
      ) : null}
      <div className="field">
        <label htmlFor={usernameId}>Username</label>
        <input
          id={usernameId}
          ref={usernameRef}
          name="username"
          type="text"
          className="input"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          value={username}
          onChange={(event) => {
            setUsername(event.target.value);
            markEdited();
          }}
        />
      </div>
      <div className="field">
        <label htmlFor={passwordId}>Password</label>
        <input
          id={passwordId}
          ref={passwordRef}
          name="password"
          type="password"
          className="input"
          autoComplete="current-password"
          value={password}
          aria-invalid={state.kind === "invalid" || undefined}
          aria-describedby={state.kind === "invalid" ? errorId : undefined}
          onChange={(event) => {
            setPassword(event.target.value);
            markEdited();
          }}
        />
      </div>
      <button
        type="submit"
        className="button button-primary button-block"
        disabled={state.kind === "submitting" || locked}
      >
        {state.kind === "submitting" ? "Signing in…" : "Sign in"}
      </button>
      {/* Below the button, so a message never moves the form. */}
      <div className="form-outcome" aria-live="polite">
        {state.kind === "invalid" ? (
          <p className="field-error" id={errorId}>
            Username or password is incorrect.
          </p>
        ) : null}
        {throttled ? (
          <>
            <p className="field-error">Too many attempts.</p>
            <p className="login-countdown">
              {secondsRemaining === null
                ? "Try again later."
                : secondsRemaining > 0
                  ? `Try again in ${Math.floor(secondsRemaining / 60)} min ${secondsRemaining % 60} s.`
                  : "Try again now."}
            </p>
          </>
        ) : null}
        {state.kind === "disabled" ? (
          <>
            <p className="field-error">This account is disabled.</p>
            <p>Contact an administrator.</p>
          </>
        ) : null}
        {state.kind === "temp-expired" ? (
          <>
            <p className="field-error">Temporary password expired.</p>
            <p>Ask an administrator for a new one.</p>
          </>
        ) : null}
        {state.kind === "server-error" ? (
          <p className="field-error">Couldn&apos;t sign in. Try again.</p>
        ) : null}
        {state.kind === "not-signed-in" ? (
          <p className="field-error">
            Not signed in. Check your connection and try again.
          </p>
        ) : null}
        {state.kind === "different-session" ? (
          <p className="field-error">
            Still signed in as {state.username}. Try again.
          </p>
        ) : null}
        {state.kind === "unknown" ? (
          <p className="field-error">
            {state.cause === "server-error"
              ? "Sign-in outcome unknown. Try again."
              : "Sign-in outcome unknown. Check your connection and try again."}
          </p>
        ) : null}
      </div>
    </form>
  );
}

/** Where to go after signing in. Null when the browser's history knows. */
function destination(next: string | null): string | null {
  if (next !== "referrer") return sanitizeNextPath(next);
  if (!document.referrer) return null;
  try {
    const referrer = new URL(document.referrer);
    return sanitizeNextPath(
      referrer.origin === window.location.origin
        ? `${referrer.pathname}${referrer.search}${referrer.hash}`
        : null,
    );
  } catch {
    return sanitizeNextPath(null);
  }
}

export function SignIn({
  next,
  expired,
  unsaved,
}: {
  next: string | null;
  expired: boolean;
  unsaved: boolean;
}) {
  const [lastUsername, setLastUsername] = useState("");

  useEffect(() => {
    // The username is not a secret; it lets re-authentication return to the
    // prior task with one field already filled. Restricted storage just
    // degrades to an empty field.
    if (expired) setLastUsername(safeStorageGet(LAST_USERNAME_KEY) ?? "");
  }, [expired]);

  return (
    <main className="login">
      <LoginForm
        notice={expired ? "session-expired" : undefined}
        unsaved={unsaved}
        initialUsername={lastUsername}
        onSuccess={(user) => {
          safeStorageSet(LAST_USERNAME_KEY, user.username);
          markSessionActive();
          // Every successful login (including replacing an existing session
          // with another account) publishes a CHANGED version so other tabs
          // refresh immediately.
          publishSessionChange();
          const target = destination(next);
          if (target === null) window.history.back();
          else page.leaveTo(isNewHere(user) ? withoutTask(target) : target);
        }}
      />
    </main>
  );
}
