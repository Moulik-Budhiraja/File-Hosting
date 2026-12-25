export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly hasErrorEnvelope: boolean,
    public readonly retryAfterSeconds: number | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiFetchOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  skipUnauthorizedHandler?: boolean;
  /** For signing in and for finding out who is signed in, which are the same
   * whoever asks. */
  whoever?: boolean;
}

type UnauthorizedHandler = () => void;

const unauthorizedHandlers = new Set<UnauthorizedHandler>();
const forbiddenHandlers = new Set<UnauthorizedHandler>();

export function onUnauthorized(handler: UnauthorizedHandler): () => void {
  unauthorizedHandlers.add(handler);
  return () => unauthorizedHandlers.delete(handler);
}

// A 403 on a session request is authoritative evidence of role drift
// (e.g. this admin was demoted in another tab). Subscribers refresh the
// identity before rendering any further privileged UI.
export function onForbidden(handler: UnauthorizedHandler): () => void {
  forbiddenHandlers.add(handler);
  return () => forbiddenHandlers.delete(handler);
}

// Another tab can sign someone else in at any moment, and the browser then
// sends their cookie with whatever this page asks for next. From the first
// sign of that until it is known who is signed in, nothing is sent. What the
// last person asked for is never answered after that, so nothing can follow
// from it.
let session = 0;
let person = 0;

interface Doubt {
  check: () => Promise<void>;
  over: Promise<void>;
  end: () => void;
}
let doubt: Doubt | null = null;
const replacedHandlers = new Set<() => void>();

const never = () => new Promise<never>(() => undefined);

/** Changes with every sign of a new session. An answer to something asked
 * before says nothing about the session there is now. */
export function sessionNow(): number {
  return session;
}

/** Holds requests back until `settleSession` is called, which `check` does
 * once it has an answer. */
export function doubtSession(check: () => Promise<void>): void {
  session += 1;
  const overtaken = doubt;
  let end!: () => void;
  const over = new Promise<void>((done) => (end = done));
  doubt = { check, over, end };
  // What waited on the last check, which may never come back, now waits on
  // this one.
  overtaken?.end();
}

export function settleSession({ replaced }: { replaced: boolean }): void {
  const settled = doubt;
  doubt = null;
  if (replaced) {
    session += 1;
    person += 1;
    for (const handler of [...replacedHandlers]) handler();
  }
  settled?.end();
}

/** Called right when someone else turns out to be signed in, before anything
 * more can be sent in their name. */
export function onSessionReplaced(handler: () => void): () => void {
  replacedHandlers.add(handler);
  return () => replacedHandlers.delete(handler);
}

/** Rejects once a check ended without an answer and no newer one took over. */
async function unanswered(asked: Doubt): Promise<void> {
  await asked.check();
  if (doubt === asked) throw new TypeError("Nobody could say who this is");
}

/**
 * Null when it is known who is signed in. Otherwise resolves once it is, and
 * never when that is someone else, because whoever asked is gone.
 */
export function sessionCertain(): Promise<void> | null {
  if (!doubt) return null;
  const asking = person;
  return (async () => {
    while (doubt) await Promise.race([doubt.over, unanswered(doubt)]);
    if (asking !== person) await never();
  })();
}

// Lets non-JSON call sites (streamed uploads) route their 401s through the
// same session-expiry flow as apiFetch.
export function notifyUnauthorized(asked: number): void {
  if (asked !== session) return;
  for (const handler of unauthorizedHandlers) handler();
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

export async function apiFetch<T = unknown>(
  url: string,
  options: ApiFetchOptions = {},
): Promise<T> {
  const asking = person;
  try {
    const wait = options.whoever ? null : sessionCertain();
    if (wait) await wait;
    return await request<T>(url, options);
  } finally {
    if (!options.whoever && asking !== person) await never();
  }
}

async function request<T>(url: string, options: ApiFetchOptions): Promise<T> {
  const init: RequestInit = {
    method: options.method ?? "GET",
    credentials: "same-origin",
    signal: options.signal,
  };
  if (options.body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(options.body);
  }
  const asked = session;
  const response = await fetch(url, init);
  if (!response.ok) {
    let code = "internal_error";
    let message = "The server could not complete the request";
    let hasErrorEnvelope = false;
    try {
      const payload = (await response.json()) as {
        error?: { code?: unknown; message?: unknown };
      };
      if (
        typeof payload.error?.code === "string" &&
        typeof payload.error?.message === "string"
      ) {
        hasErrorEnvelope = true;
        code = payload.error.code;
        message = payload.error.message;
      }
    } catch {
      // Non-JSON error bodies keep the generic mapping.
    }
    if (response.status === 401 && !options.skipUnauthorizedHandler)
      notifyUnauthorized(asked);
    if (response.status === 403 && asked === session) {
      for (const handler of forbiddenHandlers) handler();
    }
    const retryAfter = Number(response.headers.get("retry-after"));
    const retryAfterSeconds =
      Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 86_400
        ? retryAfter
        : null;
    throw new ApiError(
      response.status,
      code,
      message,
      hasErrorEnvelope,
      retryAfterSeconds,
    );
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
