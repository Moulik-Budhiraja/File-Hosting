import { afterEach, describe, expect, test, vi } from "vitest";

import {
  ApiError,
  apiFetch,
  doubtSession,
  onSessionReplaced,
  settleSession,
} from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

test("apiFetch returns parsed JSON on success", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => jsonResponse(200, { user: { id: "u1" } })),
  );
  const body = await apiFetch<{ user: { id: string } }>("/api/auth/me");
  expect(body.user.id).toBe("u1");
});

test("apiFetch throws ApiError with server code and message", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonResponse(409, {
        error: {
          code: "last_active_admin",
          message: "The last active admin cannot be disabled or demoted",
        },
      }),
    ),
  );
  const failure = await apiFetch("/api/users/u1", {
    method: "PATCH",
    body: { active: false },
  }).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(ApiError);
  const apiError = failure as ApiError;
  expect(apiError.status).toBe(409);
  expect(apiError.code).toBe("last_active_admin");
  expect(apiError.message).toContain("last active admin");
});

test("apiFetch exposes a valid Retry-After window", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: { code: "login_throttled", message: "Too many attempts" },
          }),
          {
            status: 429,
            headers: {
              "content-type": "application/json",
              "retry-after": "272",
            },
          },
        ),
    ),
  );
  const failure = await apiFetch("/api/auth/login").catch(
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(ApiError);
  expect((failure as ApiError).retryAfterSeconds).toBe(272);
});

test("apiFetch maps malformed error bodies to a generic internal error", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("bad gateway", { status: 502 })),
  );
  const failure = await apiFetch("/api/files").then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(ApiError);
  expect((failure as ApiError).status).toBe(502);
  expect((failure as ApiError).code).toBe("internal_error");
});

test("apiFetch sends JSON bodies with same-origin credentials", async () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  await apiFetch("/api/auth/password", {
    method: "POST",
    body: { current_password: "a", new_password: "b" },
  });
  const [url, init] = fetchMock.mock.calls[0] as unknown as [
    string,
    RequestInit,
  ];
  expect(url).toBe("/api/auth/password");
  expect(init.method).toBe("POST");
  expect(init.credentials).toBe("same-origin");
  expect(init.headers).toMatchObject({ "content-type": "application/json" });
  expect(JSON.parse(init.body as string)).toEqual({
    current_password: "a",
    new_password: "b",
  });
});

test("apiFetch notifies the registered unauthorized handler on 401", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonResponse(401, {
        error: {
          code: "unauthorized",
          message: "A valid bearer token is required",
        },
      }),
    ),
  );
  const seen: string[] = [];
  const { onUnauthorized } = await import("./api");
  const release = onUnauthorized(() => seen.push("expired"));
  try {
    await apiFetch("/api/api-keys").catch(() => null);
    expect(seen).toEqual(["expired"]);
  } finally {
    release();
  }
});

test("login requests skip the unauthorized handler so bad credentials stay inline", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonResponse(401, {
        error: {
          code: "invalid_credentials",
          message: "Invalid username or password",
        },
      }),
    ),
  );
  const seen: string[] = [];
  const { onUnauthorized } = await import("./api");
  const release = onUnauthorized(() => seen.push("expired"));
  try {
    await apiFetch("/api/auth/login", {
      method: "POST",
      body: { username: "x", password: "y" },
      skipUnauthorizedHandler: true,
    }).catch(() => null);
    expect(seen).toEqual([]);
  } finally {
    release();
  }
});

describe("when someone else may have signed in", () => {
  const later = () => new Promise((done) => setTimeout(done, 5));
  /** Says how a request ended, or "waiting". */
  const follow = (request: Promise<unknown>) => {
    const seen = { state: "waiting" };
    request.then(
      () => (seen.state = "answered"),
      () => (seen.state = "failed"),
    );
    return seen;
  };
  afterEach(() => settleSession({ replaced: false }));

  test("nothing is sent until it is known who it is, signing out included", async () => {
    const fetch = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal("fetch", fetch);
    doubtSession(() => new Promise(() => undefined));
    const signOut = follow(
      apiFetch("/api/auth/logout", {
        method: "POST",
        skipUnauthorizedHandler: true,
      }),
    );
    await later();
    expect(fetch).not.toHaveBeenCalled();
    settleSession({ replaced: false });
    await later();
    expect(fetch).toHaveBeenCalledOnce();
    expect(signOut.state).toBe("answered");
  });

  test("whatever the last person asked for is never answered", async () => {
    const answers: Array<(response: Response | Error) => void> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve, reject) =>
            answers.push((answer) =>
              answer instanceof Error ? reject(answer) : resolve(answer),
            ),
          ),
      ),
    );
    const stored = follow(apiFetch("/api/api-keys", { method: "POST" }));
    const lost = follow(apiFetch("/api/api-keys", { method: "POST" }));
    doubtSession(() => new Promise(() => undefined));
    const held = follow(apiFetch("/api/api-keys", { method: "POST" }));
    settleSession({ replaced: true });
    answers[0]!(jsonResponse(201, {}));
    answers[1]!(new TypeError("Failed to fetch"));
    await later();
    // An answer, a failure to retry after, or a turn: none of them comes.
    expect([stored, lost, held].map((each) => each.state)).toEqual([
      "waiting",
      "waiting",
      "waiting",
    ]);
    expect(answers).toHaveLength(2);
    // The next person's requests go through.
    const next = follow(apiFetch("/api/api-keys"));
    answers[2]!(jsonResponse(200, {}));
    await later();
    expect(next.state).toBe("answered");
  });

  test("a check that is overtaken holds nothing up", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, {})),
    );
    // Never comes back, as with a connection that hangs.
    doubtSession(() => new Promise(() => undefined));
    const waiting = follow(apiFetch("/api/files"));
    await later();
    doubtSession(async () => settleSession({ replaced: false }));
    settleSession({ replaced: false });
    await later();
    expect(waiting.state).toBe("answered");
  });

  test("when the check that took over fails, waiting ends and nothing is sent later", async () => {
    const fetch = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal("fetch", fetch);
    doubtSession(() => new Promise(() => undefined));
    const signOut = follow(apiFetch("/api/auth/logout", { method: "POST" }));
    await later();
    doubtSession(async () => undefined);
    await later();
    expect(signOut.state).toBe("failed");
    settleSession({ replaced: false });
    await later();
    expect(fetch).not.toHaveBeenCalled();
  });

  test("a check without an answer fails what waits on it, and nothing is sent", async () => {
    const fetch = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal("fetch", fetch);
    doubtSession(async () => undefined);
    const waiting = follow(apiFetch("/api/files"));
    await later();
    expect(waiting.state).toBe("failed");
    expect(fetch).not.toHaveBeenCalled();
  });

  test("everyone is told before the next request goes out", async () => {
    const order: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        order.push(url);
        return jsonResponse(200, {});
      }),
    );
    const release = onSessionReplaced(() => {
      order.push("told");
      void apiFetch("/api/next");
    });
    doubtSession(() => new Promise(() => undefined));
    settleSession({ replaced: true });
    await later();
    release();
    expect(order).toEqual(["told", "/api/next"]);
  });
});
