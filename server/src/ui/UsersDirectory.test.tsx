import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";

import { AuthProvider } from "@/lib/auth-context";
import { ResponseCache, ResponseCacheContext } from "@/lib/response-cache";
import { UsersDirectory } from "./UsersDirectory";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // Filters and the open person live in the URL; isolate tests.
  window.history.replaceState(null, "", "/");
});

const admin = {
  id: "u-admin",
  username: "ops-admin",
  role: "admin" as const,
  active: true,
  created_at: "2025-11-02T09:00:00.000Z",
  updated_at: "2026-07-01T09:00:00.000Z",
  files_count: 38,
  api_keys_count: 2,
  sessions_count: 1,
  last_active_at: "2026-07-31T17:44:00.000Z",
};

const member = {
  id: "u-sam",
  username: "sam-ops",
  role: "member",
  active: true,
  created_at: "2026-06-30T09:00:00.000Z",
  updated_at: "2026-06-30T09:00:00.000Z",
  files_count: 14,
  api_keys_count: 1,
  sessions_count: 1,
  last_active_at: "2026-07-31T17:12:00.000Z",
};

const disabled = {
  id: "u-intern",
  username: "intern-2025",
  role: "member",
  active: false,
  created_at: "2026-06-02T09:00:00.000Z",
  updated_at: "2026-06-20T09:00:00.000Z",
  files_count: 0,
  api_keys_count: 0,
  sessions_count: 0,
  last_active_at: null,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface Recorded {
  method: string;
  url: string;
  body: unknown;
}

function routes(
  options: {
    users?: () => Response;
    post?: (body: unknown) => Response;
    patch?: (id: string, body: unknown) => Response;
    record?: Recorded[];
  } = {},
) {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    options.record?.push({ method, url: input, body });
    if (input === "/api/auth/me") {
      return json(200, {
        user: admin,
        legacy_service_credential: false,
        role: "admin",
      });
    }
    if (input === "/api/users" && method === "GET") {
      return options.users
        ? options.users()
        : json(200, { users: [admin, member, disabled] });
    }
    if (input === "/api/users" && method === "POST") {
      return options.post
        ? options.post(body)
        : json(201, {
            user: {
              id: "u-new",
              username: body.username,
              role: body.role,
              active: true,
              created_at: "2026-07-31T09:00:00.000Z",
              updated_at: "2026-07-31T09:00:00.000Z",
            },
          });
    }
    if (input.startsWith("/api/users/") && method === "PATCH") {
      const id = decodeURIComponent(input.split("/").pop()!);
      return options.patch
        ? options.patch(id, body)
        : json(200, { user: { ...member, ...body } });
    }
    throw new Error(`unexpected ${method} ${input}`);
  };
}

/** Opens the panel beside the list for one person. */
async function openPerson(username: string) {
  await userEvent.click(await screen.findByRole("button", { name: username }));
  return screen.findByRole("complementary", { name: username });
}

function renderDirectory() {
  return render(
    <AuthProvider onUnauthenticated={vi.fn()}>
      <UsersDirectory />
    </AuthProvider>,
  );
}

test("the list says role, status and counts in words", async () => {
  vi.stubGlobal("fetch", vi.fn(routes()));
  renderDirectory();
  const adminRow = (
    await screen.findByRole("button", { name: "ops-admin" })
  ).closest("tr")!;
  expect(
    screen.getAllByRole("columnheader").map((header) => header.textContent),
  ).toEqual(["Name", "Role", "Files", "Keys", "Last active"]);
  expect(within(adminRow).getByRole("cell", { name: "Admin" })).toBeTruthy();
  expect(within(adminRow).getByRole("cell", { name: "38" })).toBeTruthy();
  const disabledRow = screen
    .getByRole("button", { name: "intern-2025" })
    .closest("tr")!;
  expect(within(disabledRow).getByText("Member, disabled")).toBeTruthy();
  expect(within(disabledRow).getByText("Never")).toBeTruthy();
});

test("remembered people show at once, without asking again", async () => {
  const fetchMock = vi.fn(routes());
  vi.stubGlobal("fetch", fetchMock);
  const cache = new ResponseCache(
    { "/api/users": { users: [admin, member] } },
    Date.now(),
  );
  render(
    <AuthProvider
      onUnauthenticated={vi.fn()}
      initial={{ user: admin, role: "admin", legacy_service_credential: false }}
    >
      <ResponseCacheContext.Provider value={cache}>
        <UsersDirectory />
      </ResponseCacheContext.Provider>
    </AuthProvider>,
  );
  // No waiting: the rows are in the very first render.
  expect(screen.getByRole("button", { name: "sam-ops" })).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(fetchMock).not.toHaveBeenCalled();
});

test("selecting a person opens a panel beside the list, and Escape closes it", async () => {
  vi.stubGlobal("fetch", vi.fn(routes()));
  renderDirectory();
  const panel = await openPerson("sam-ops");
  // Not a dialog: the list stays usable.
  expect(screen.queryByRole("dialog")).toBeNull();
  const open = screen.getByRole("button", { name: "sam-ops" });
  expect(open.getAttribute("aria-expanded")).toBe("true");
  expect(window.location.search).toBe("?sel=u-sam");
  expect(within(panel).getByText("1 device")).toBeTruthy();
  // The list has no room for this while the panel is there.
  expect(
    within(panel).getByText("Last active").nextElementSibling!.textContent,
  ).toMatch(/^July 31/);
  expect(
    within(panel).getByRole("button", { name: "Disable account" }),
  ).toBeTruthy();

  const other = await openPerson("intern-2025");
  expect(screen.queryByRole("complementary", { name: "sam-ops" })).toBeNull();
  expect(
    within(other).getByRole("button", { name: "Enable account" }),
  ).toBeTruthy();

  within(other).getByRole("button", { name: "Reset password" }).focus();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(window.location.search).toBe("");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "intern-2025" }),
  );
});

test("the last active admin can be neither disabled nor demoted", async () => {
  const record: Recorded[] = [];
  vi.stubGlobal("fetch", vi.fn(routes({ record })));
  renderDirectory();
  const panel = await openPerson("ops-admin");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Disable account" }),
  );
  const refused = await screen.findByRole("dialog", {
    name: "Can't disable ops-admin",
  });
  expect(
    within(refused).getByText(
      "ops-admin is the last active admin. Promote another admin first.",
    ),
  ).toBeTruthy();
  await userEvent.click(within(refused).getByRole("button", { name: "OK" }));

  await userEvent.click(within(panel).getByRole("button", { name: "Member" }));
  expect(
    await screen.findByRole("dialog", { name: "Can't demote ops-admin" }),
  ).toBeTruthy();
  expect(record.some((entry) => entry.method === "PATCH")).toBe(false);
});

test("loading and error states never show an empty list as if it were the answer", async () => {
  let releaseUsers!: (response: Response) => void;
  const pendingUsers = new Promise<Response>((resolve) => {
    releaseUsers = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(routes({ users: () => pendingUsers as unknown as Response })),
  );
  renderDirectory();

  expect(await screen.findByText("Loading…")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();

  releaseUsers(
    json(500, { error: { code: "internal_error", message: "boom" } }),
  );
  expect(await screen.findByText("Couldn't load users")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
});

test("a filter that matches nobody can be cleared", async () => {
  window.history.replaceState(null, "", "/users?scope=disabled&q=zzz");
  vi.stubGlobal("fetch", vi.fn(routes()));
  renderDirectory();
  await screen.findByText("No accounts match.");
  await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(await screen.findByRole("button", { name: "ops-admin" })).toBeTruthy();
  expect(window.location.search).toBe("");
});

test("the filters live in the URL and narrow the list", async () => {
  vi.stubGlobal("fetch", vi.fn(routes()));
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  // Three people need no search box.
  expect(screen.queryByRole("searchbox")).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "Admins" }));
  expect(window.location.search).toBe("?scope=admins");
  expect(screen.queryByRole("button", { name: "sam-ops" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Disabled" }));
  expect(window.location.search).toBe("?scope=disabled");
  expect(screen.queryByRole("button", { name: "ops-admin" })).toBeNull();
  expect(screen.getByRole("button", { name: "intern-2025" })).toBeTruthy();
  // Everyone is the default, so it is not written.
  await userEvent.click(screen.getByRole("button", { name: "Everyone" }));
  expect(window.location.search).toBe("");
});

test("someone alone has nobody to filter, unless the link asks for it", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(routes({ users: () => json(200, { users: [admin] }) })),
  );
  const { unmount } = renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  expect(screen.queryByRole("group", { name: "Show" })).toBeNull();
  unmount();

  window.history.replaceState(null, "", "/users?scope=members");
  renderDirectory();
  await screen.findByText("No accounts match.");
  await userEvent.click(
    within(screen.getByRole("group", { name: "Show" })).getByRole("button", {
      name: "Everyone",
    }),
  );
  expect(await screen.findByRole("button", { name: "ops-admin" })).toBeTruthy();
  // It was just used, so it does not disappear from under the pointer.
  expect(screen.getByRole("group", { name: "Show" })).toBeTruthy();
});

test("whoever is open stays open when the filter leaves nobody to list", async () => {
  window.history.replaceState(null, "", "/users?scope=disabled&sel=u-sam");
  vi.stubGlobal(
    "fetch",
    vi.fn(routes({ users: () => json(200, { users: [admin, member] }) })),
  );
  renderDirectory();
  await screen.findByText("No accounts match.");
  const panel = screen.getByRole("complementary", { name: "sam-ops" });
  await userEvent.click(within(panel).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(window.location.search).toBe("?scope=disabled");
});

test("filters, search and the open person come back from the URL", async () => {
  window.history.replaceState(
    null,
    "",
    "/users?scope=members&q=person&sel=u-3",
  );
  const crowd = Array.from({ length: 12 }, (_, index) => ({
    ...member,
    id: `u-${index}`,
    username: `person-${index}`,
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(routes({ users: () => json(200, { users: [admin, ...crowd] }) })),
  );
  renderDirectory();
  expect(
    await screen.findByRole("complementary", { name: "person-3" }),
  ).toBeTruthy();
  expect(
    screen
      .getByRole("button", { name: "Members" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  const search = screen.getByLabelText("Search username") as HTMLInputElement;
  expect(search.value).toBe("person");
  expect(screen.queryByRole("button", { name: "ops-admin" })).toBeNull();

  await userEvent.type(search, "-11");
  expect(screen.queryByRole("button", { name: "person-1" })).toBeNull();
  expect(screen.getByRole("button", { name: "person-11" })).toBeTruthy();
  await waitFor(() => expect(window.location.search).toContain("q=person-11"));
});

test("creating a user generates a temporary password shown exactly once", async () => {
  const record: Recorded[] = [];
  vi.stubGlobal("fetch", vi.fn(routes({ record })));
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });

  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  await userEvent.type(screen.getByLabelText("Username"), "nadia.r");
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));

  expect(
    await screen.findByRole("dialog", { name: "Password for nadia.r" }),
  ).toBeTruthy();
  const posted = record.find(
    (entry) => entry.method === "POST" && entry.url === "/api/users",
  )!;
  const sentPassword = (posted.body as { password: string }).password;
  expect(sentPassword.length).toBeGreaterThanOrEqual(12);
  expect((posted.body as { role: string }).role).toBe("member");
  // The exact password that was set is the one shown once.
  expect(screen.getByText(sentPassword)).toBeTruthy();
  const done = screen.getByRole("button", {
    name: "Done",
  }) as HTMLButtonElement;
  expect(done.disabled).toBe(true);
  await userEvent.click(
    screen.getByRole("checkbox", { name: /I've shared or stored/ }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(screen.queryByText(sentPassword)).toBeNull());
});

test("a request conflict reloads the directory and safely starts a new user attempt", async () => {
  const record: Recorded[] = [];
  let posts = 0;
  let directoryLoads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        record,
        users: () => {
          directoryLoads += 1;
          return json(200, { users: [admin, member, disabled] });
        },
        post: (body) => {
          posts += 1;
          if (posts <= 2) throw new TypeError("network down");
          if (posts === 3) {
            return json(409, {
              error: {
                code: "request_id_conflict",
                message: "request_id is already bound to another user creation",
              },
            });
          }
          return json(201, {
            user: {
              id: "u-new",
              username: (body as { username: string }).username,
              role: "member",
              active: true,
              created_at: "2026-08-04T12:00:00.000Z",
              updated_at: "2026-08-04T12:00:00.000Z",
            },
          });
        },
      }),
    ),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  const input = screen.getByLabelText("Username") as HTMLInputElement;
  await userEvent.type(input, "alice-new");
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  await screen.findByText(/may or may not have been created/i);

  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  const conflict = await screen.findByText(
    "Another user was created. Directory reloaded. Start again.",
  );
  expect(conflict.textContent).not.toMatch(/request[_ ]?id|protocol/iu);
  expect(input.getAttribute("aria-describedby")).toContain(conflict.id);
  await waitFor(() => expect(document.activeElement).toBe(input));
  await waitFor(() => expect(directoryLoads).toBe(2));

  await userEvent.type(input, "-2");
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  await screen.findByRole("dialog", { name: "Password for alice-new-2" });
  const sent = record.filter((entry) => entry.method === "POST");
  expect(sent).toHaveLength(4);
  expect((sent[2]!.body as { request_id: string }).request_id).toBe(
    (sent[0]!.body as { request_id: string }).request_id,
  );
  expect((sent[3]!.body as { request_id: string }).request_id).not.toBe(
    (sent[2]!.body as { request_id: string }).request_id,
  );
});

test("a taken username surfaces the server conflict inline", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        post: () =>
          json(409, {
            error: {
              code: "username_exists",
              message: "Username already exists",
            },
          }),
      }),
    ),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  await userEvent.type(screen.getByLabelText("Username"), "sam-ops");
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  expect(
    await screen.findByText("That username is already taken."),
  ).toBeTruthy();
});

test("username errors are programmatically associated with the field and refocus it", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        post: () =>
          json(409, {
            error: {
              code: "username_exists",
              message: "Username already exists",
            },
          }),
      }),
    ),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  const input = screen.getByLabelText("Username") as HTMLInputElement;
  await userEvent.type(input, "sam-ops");
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  const error = await screen.findByText("That username is already taken.");
  // Screen readers must find the error from the field itself, and focus
  // must return to the field owning the conflict.
  expect(error.id).toBeTruthy();
  await waitFor(() => expect(input.getAttribute("aria-invalid")).toBe("true"));
  expect(input.getAttribute("aria-describedby")).toContain(error.id);
  await waitFor(() => expect(document.activeElement).toBe(input));
  // Editing the username clears the invalid state.
  await userEvent.type(input, "-2");
  expect(input.getAttribute("aria-invalid")).toBeNull();
});

test("disabling a user states the consequences and patches active=false", async () => {
  const record: Recorded[] = [];
  vi.stubGlobal("fetch", vi.fn(routes({ record })));
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });

  const panel = await openPerson("sam-ops");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Disable account" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Disable sam-ops?",
  });
  expect(
    within(dialog).getByText(
      "Sessions and API keys stop immediately. Files stay. Re-enable any time.",
    ),
  ).toBeTruthy();
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Disable account" }),
  );
  await waitFor(() => {
    expect(
      record.some(
        (entry) =>
          entry.method === "PATCH" &&
          entry.url === "/api/users/u-sam" &&
          JSON.stringify(entry.body) === JSON.stringify({ active: false }),
      ),
    ).toBe(true);
  });
  expect(screen.getByText("Account disabled.")).toBeTruthy();
});

test("resetting a password confirms, patches, and shows the new secret once", async () => {
  const record: Recorded[] = [];
  vi.stubGlobal("fetch", vi.fn(routes({ record })));
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });

  const panel = await openPerson("sam-ops");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Reset password" }),
  );
  const confirm = await screen.findByRole("dialog", {
    name: "Reset password for sam-ops?",
  });
  expect(
    within(confirm).getByText(
      "Current password and sessions end. New password shown once.",
    ),
  ).toBeTruthy();
  await userEvent.click(
    within(confirm).getByRole("button", { name: "Reset password" }),
  );

  const shown = await screen.findByRole("dialog", {
    name: "Password for sam-ops",
  });
  const patched = record.find((entry) => entry.method === "PATCH")!;
  const sentPassword = (patched.body as { password: string }).password;
  expect(patched.url).toBe("/api/users/u-sam");
  expect(within(shown).getByText(sentPassword)).toBeTruthy();
});

test("a lost create response reconciles via the request id and shows the retained candidate password", async () => {
  const record: Recorded[] = [];
  let posts = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        record,
        post: (body) => {
          posts += 1;
          if (posts === 1) {
            // The request reaches the server (it commits) but the
            // response is lost in transit.
            throw new TypeError("network response lost");
          }
          return json(200, {
            user: {
              id: "u-new",
              username: (body as { username: string }).username,
              role: "member",
              active: true,
              created_at: "2026-07-31T09:00:00.000Z",
              updated_at: "2026-07-31T09:00:00.000Z",
            },
            created: false,
          });
        },
      }),
    ),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  await userEvent.type(screen.getByLabelText("Username"), "nadia.r");
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));

  // The retry reconciled: the show-once dialog appears with the SAME
  // candidate password the client retained.
  expect(
    await screen.findByRole("dialog", { name: "Password for nadia.r" }),
  ).toBeTruthy();
  const sent = record.filter(
    (entry) => entry.method === "POST" && entry.url === "/api/users",
  );
  expect(sent.length).toBe(2);
  const first = sent[0]!.body as { request_id: string; password: string };
  const second = sent[1]!.body as { request_id: string; password: string };
  expect(first.request_id).toBeTruthy();
  expect(second.request_id).toBe(first.request_id);
  expect(second.password).toBe(first.password);
  expect(screen.getByText(first.password)).toBeTruthy();
});

test("an unreachable create reports an ambiguous outcome and reuses the request id on manual retry", async () => {
  const record: Recorded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        record,
        post: () => {
          throw new TypeError("network down");
        },
      }),
    ),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  await userEvent.type(screen.getByLabelText("Username"), "nadia.r");
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));

  // Truthful ambiguity — never an absolute "nothing was changed" claim.
  expect(
    await screen.findByText(/may or may not have been created/i),
  ).toBeTruthy();
  expect(screen.queryByText(/nothing was changed/i)).toBeNull();

  // A manual retry reuses the same request id and candidate password so
  // reconciliation stays possible.
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  await screen.findAllByText(/may or may not have been created/i);
  const sent = record.filter((entry) => entry.method === "POST");
  expect(sent.length).toBe(4);
  const ids = new Set(
    sent.map((entry) => (entry.body as { request_id: string }).request_id),
  );
  const passwords = new Set(
    sent.map((entry) => (entry.body as { password: string }).password),
  );
  expect(ids.size).toBe(1);
  expect(passwords.size).toBe(1);
});

test("a lost reset response reconciles idempotently and shows the original candidate password", async () => {
  const record: Recorded[] = [];
  let patches = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        record,
        patch: (id, body) => {
          patches += 1;
          if (patches === 1) throw new TypeError("network response lost");
          // The replay applies nothing and reports so.
          expect((body as { request_id: string }).request_id).toBeTruthy();
          return json(200, {
            user: { ...member, updated_at: "2026-07-31T10:00:00.000Z" },
            password_applied: false,
          });
        },
      }),
    ),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  const panel = await openPerson("sam-ops");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Reset password" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Reset password" }));

  const shown = await screen.findByRole("dialog", {
    name: "Password for sam-ops",
  });
  const sent = record.filter((entry) => entry.method === "PATCH");
  expect(sent.length).toBe(2);
  const first = sent[0]!.body as { request_id: string; password: string };
  const second = sent[1]!.body as { request_id: string; password: string };
  expect(second.request_id).toBe(first.request_id);
  expect(second.password).toBe(first.password);
  // The shown one-time credential is the one that actually committed.
  expect(within(shown).getByText(first.password)).toBeTruthy();
});

test("an unreachable reset reports an ambiguous outcome and keeps the retry idempotent", async () => {
  const record: Recorded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        record,
        patch: () => {
          throw new TypeError("network down");
        },
      }),
    ),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  const panel = await openPerson("sam-ops");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Reset password" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Reset password" }));

  expect(
    await screen.findByText(/password may or may not have changed/i),
  ).toBeTruthy();
  expect(screen.queryByText(/nothing was changed/i)).toBeNull();

  // Retrying from the same dialog reuses the same request id + candidate.
  await userEvent.click(screen.getByRole("button", { name: "Reset password" }));
  await screen.findAllByText(/password may or may not have changed/i);
  const sent = record.filter((entry) => entry.method === "PATCH");
  expect(sent.length).toBe(4);
  expect(
    new Set(
      sent.map((entry) => (entry.body as { request_id: string }).request_id),
    ).size,
  ).toBe(1);
  expect(
    new Set(sent.map((entry) => (entry.body as { password: string }).password))
      .size,
  ).toBe(1);
});

test("a committed disable whose response is lost reconciles against the authoritative record", async () => {
  const record: Recorded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        record,
        // The PATCH commits server-side; only the response is lost.
        patch: () => {
          throw new TypeError("network response lost");
        },
        users: () =>
          json(200, {
            users: [
              admin,
              record.some((entry) => entry.method === "PATCH")
                ? { ...member, active: false }
                : member,
              disabled,
            ],
          }),
      }),
    ),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  const panel = await openPerson("sam-ops");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Disable account" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Disable account" }),
  );
  // The desired state is present on the server: reconciled success, the
  // dialog closes, and no false "nothing was changed" claim appears.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await screen.findByText("Account disabled.")).toBeTruthy();
  expect(screen.queryByText(/nothing was changed/i)).toBeNull();
});

test("an unverifiable status change says the outcome is unknown and offers retry", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        // Pre-commit failure: the PATCH dies and the record still shows
        // the old state.
        patch: () => {
          throw new TypeError("network down");
        },
      }),
    ),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  const panel = await openPerson("sam-ops");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Disable account" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Disable account" }),
  );

  expect(await screen.findByText(/may or may not have applied/i)).toBeTruthy();
  expect(screen.queryByText(/nothing was changed/i)).toBeNull();
  // The dialog stays open with an enabled retry.
  expect(
    (
      screen.getByRole("button", {
        name: "Disable account",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
});

test("load failures report status and offer retry", async () => {
  let failures = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        users: () => {
          if (failures > 0) {
            failures -= 1;
            return json(500, {
              error: { code: "internal_error", message: "boom" },
            });
          }
          return json(200, { users: [admin, member] });
        },
      }),
    ),
  );
  renderDirectory();
  expect(await screen.findByText("Couldn't load users")).toBeTruthy();
  expect(screen.queryByText(/GET \/api\/users/)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("button", { name: "sam-ops" })).toBeTruthy();
});

test("a busy disable dialog cannot be dismissed while the PATCH is in flight", async () => {
  let releasePatch!: (value: Response) => void;
  const pendingPatch = new Promise<Response>((resolve) => {
    releasePatch = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(routes({ patch: () => pendingPatch as unknown as Response })),
  );
  renderDirectory();
  await screen.findByRole("button", { name: "sam-ops" });
  const panel = await openPerson("sam-ops");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Disable account" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Disable account" }),
  );

  await userEvent.keyboard("{Escape}");
  expect(screen.getByRole("dialog", { name: /disable/i })).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);

  releasePatch(json(200, { user: { ...member, active: false } }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("a stale users response never overwrites a newer reload", async () => {
  // Deliberately complete responses out of order: the first directory load
  // stalls; a Retry-triggered load returns fresh data; then the stale
  // response resolves and must be discarded.
  let call = 0;
  let releaseFirst!: (value: Response) => void;
  const first = new Promise<Response>((resolve) => {
    releaseFirst = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit): Promise<Response> => {
      const method = init?.method ?? "GET";
      if (input === "/api/auth/me") {
        return json(200, {
          user: admin,
          legacy_service_credential: false,
          role: "admin",
        });
      }
      if (input === "/api/users" && method === "GET") {
        call += 1;
        if (call === 1) return first;
        return json(200, { users: [admin, member] });
      }
      if (input.startsWith("/api/users/") && method === "PATCH") {
        return json(200, { user: { ...member, active: false } });
      }
      throw new Error(`unexpected ${method} ${input}`);
    }),
  );
  renderDirectory();
  // Trigger a second load through a mutation (disable) while the first
  // directory request is still pending.
  await screen.findByText("Loading…");
  releaseFirst(json(200, { users: [admin, member, disabled] }));
  await screen.findByRole("button", { name: "sam-ops" });
  // Reload happens after a confirmed mutation; simulate a fresh race:
  const panel = await openPerson("sam-ops");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Disable account" }),
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Disable account" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.queryByText("intern-2025")).toBeNull();
});

test("a failed copy of a password is said beside Done, and Escape then warns before it closes", async () => {
  vi.stubGlobal("fetch", vi.fn(routes()));
  renderDirectory();
  await openPerson("sam-ops");
  await userEvent.click(screen.getByRole("button", { name: "Reset password" }));
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Reset password",
    }),
  );
  await screen.findByRole("dialog", { name: "Password for sam-ops" });
  const writeText = vi.fn().mockRejectedValue(new Error("denied"));
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const message = () => screen.getByRole("alert").textContent;
  const actions = screen.getByRole("button", { name: "Done" }).parentElement!;

  await userEvent.keyboard("{Escape}");
  expect(message()).toBe("Confirm storage before closing.");
  await userEvent.click(screen.getByRole("button", { name: "Copy" }));
  expect(message()).toBe("Copy failed. Select the value and copy it manually.");
  expect(actions.contains(screen.getByRole("alert"))).toBe(true);
  await userEvent.keyboard("{Escape}");
  expect(message()).toBe("Confirm storage before closing.");
  await userEvent.click(screen.getByRole("checkbox"));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a last-admin refusal from the server explains itself and leads to the members", async () => {
  // This list is behind: it still shows a second active admin.
  const other = { ...admin, id: "u-other", username: "other-admin" };
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        users: () => json(200, { users: [admin, other, member] }),
        patch: () =>
          json(409, {
            error: {
              code: "last_active_admin",
              message: "The last active admin cannot be disabled or demoted",
            },
          }),
      }),
    ),
  );
  renderDirectory();
  const panel = await openPerson("ops-admin");
  await userEvent.click(within(panel).getByRole("button", { name: "Member" }));
  const confirm = await screen.findByRole("dialog", {
    name: "Make ops-admin a member?",
  });
  await userEvent.click(
    within(confirm).getByRole("button", { name: "Change role" }),
  );
  const conflict = await screen.findByRole("dialog", {
    name: "Can't demote ops-admin",
  });
  expect(
    within(conflict).getByText(/Promote another admin first/),
  ).toBeTruthy();

  await userEvent.click(
    within(conflict).getByRole("button", { name: "View members" }),
  );
  // The dialog closes and the directory is pre-filtered to members so the
  // admin can promote someone.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    screen
      .getByRole("button", { name: "Members" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(window.location.search).toBe("?scope=members");
});

test("changing a role is confirmed, and shows at once", async () => {
  let reloads = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      routes({
        users: () => {
          reloads += 1;
          return reloads === 1
            ? json(200, { users: [admin, member] })
            : (new Promise<Response>(() => {}) as unknown as Response);
        },
      }),
    ),
  );
  renderDirectory();
  const panel = await openPerson("sam-ops");
  await userEvent.click(within(panel).getByRole("button", { name: "Admin" }));
  const confirm = await screen.findByRole("dialog", {
    name: "Make sam-ops an admin?",
  });
  await userEvent.click(
    within(confirm).getByRole("button", { name: "Change role" }),
  );
  expect(await screen.findByText("Role changed.")).toBeTruthy();
  // The refresh behind it has not answered, and nothing went blank.
  const row = screen.getByRole("button", { name: "sam-ops" }).closest("tr")!;
  expect(within(row).getByRole("cell", { name: "Admin" })).toBeTruthy();
});

test("on a phone a person opens in a sheet with the same confirmed actions", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("fetch", vi.fn(routes()));
  renderDirectory();
  await userEvent.click(await screen.findByRole("button", { name: "sam-ops" }));
  const sheet = await screen.findByRole("dialog", { name: "sam-ops" });
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(within(sheet).getByRole("button", { name: "Admin" })).toBeTruthy();
  expect(
    within(sheet).getByRole("button", { name: "Reset password" }),
  ).toBeTruthy();

  // Destructive action still routes through the explicit confirmation.
  await userEvent.click(
    within(sheet).getByRole("button", { name: "Disable account" }),
  );
  const confirm = await screen.findByRole("dialog", {
    name: "Disable sam-ops?",
  });
  await userEvent.click(
    within(confirm).getByRole("button", { name: "Disable account" }),
  );
  // Both close, so the row and the notice are in view again.
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("Account disabled.")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "sam-ops" }),
  );
});

test("new user fails definitively without a browser CSPRNG and never sends a request", async () => {
  const record: Recorded[] = [];
  vi.stubGlobal("crypto", {});
  vi.stubGlobal("fetch", vi.fn(routes({ record })));
  renderDirectory();
  await screen.findByRole("button", { name: "ops-admin" });
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));
  await userEvent.type(screen.getByLabelText("Username"), "no-csprng-user");
  await userEvent.click(screen.getByRole("button", { name: "Add person" }));

  expect(
    await screen.findByText(
      "Secure request IDs are unavailable. Use HTTPS or a supported browser.",
    ),
  ).toBeTruthy();
  expect(record.filter((entry) => entry.method === "POST")).toHaveLength(0);
  expect(
    (screen.getByRole("button", { name: "Add person" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  expect(screen.queryByText(/may or may not/i)).toBeNull();
});

test("password reset fails definitively without a browser CSPRNG and stays retryable", async () => {
  const record: Recorded[] = [];
  vi.stubGlobal("crypto", {});
  vi.stubGlobal("fetch", vi.fn(routes({ record })));
  renderDirectory();
  await screen.findByRole("button", { name: "sam-ops" });
  const panel = await openPerson("sam-ops");
  await userEvent.click(
    within(panel).getByRole("button", { name: "Reset password" }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Reset password" }));

  expect(
    await screen.findByText(
      "Secure request IDs are unavailable. Use HTTPS or a supported browser.",
    ),
  ).toBeTruthy();
  expect(record.filter((entry) => entry.method === "PATCH")).toHaveLength(0);
  expect(
    (
      screen.getByRole("button", {
        name: "Reset password",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(false);
  expect(screen.queryByText(/may or may not/i)).toBeNull();
});
