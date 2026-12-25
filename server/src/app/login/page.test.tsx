import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  beforeEach,
  expect,
  test,
  vi,
  type MockInstance,
} from "vitest";

import { USER_SCOPE_IDENTITY_KEY } from "@/lib/auth-context";
import { page } from "@/lib/location";

import LoginPage from "./page";

let leaveTo: MockInstance<typeof page.leaveTo>;

beforeEach(() => {
  leaveTo = vi.spyOn(page, "leaveTo").mockReturnValue();
  window.history.replaceState(null, "", "/login");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

const user = {
  id: "u1",
  username: "ops-admin",
  role: "admin",
  active: true,
  created_at: "2026-07-01T00:00:00.000Z",
  updated_at: "2026-07-01T00:00:00.000Z",
};

/** Renders the page the way the server does, from the address. */
async function renderPage() {
  render(
    await LoginPage({
      searchParams: Promise.resolve(
        Object.fromEntries(new URLSearchParams(window.location.search)),
      ),
    }),
  );
}

test("the form is in the first HTML, with nothing left to load", async () => {
  const html = renderToString(
    await LoginPage({
      searchParams: Promise.resolve({ next: "/keys", expired: "1" }),
    }),
  );
  expect(html).toContain("Username");
  expect(html).toContain("Password");
  expect(html).toContain("Session expired.");
  // Sent before the script runs, it must not put the password in the URL.
  expect(html).toContain('method="post"');
});

async function signIn() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      jsonResponse(200, { user, expires_at: "2026-08-07T00:00:00.000Z" }),
    ),
  );
  await renderPage();
  await userEvent.type(await screen.findByLabelText("Username"), "ops-admin");
  await userEvent.type(screen.getByLabelText("Password"), "correct horse bat");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

test("a backslash network-path next value falls back to /files", async () => {
  window.history.replaceState(
    null,
    "",
    "/login?next=" + encodeURIComponent("/\\\\example.invalid/audit"),
  );
  await signIn();
  expect(leaveTo).toHaveBeenCalledWith("/files");
});

test("a foreign-origin absolute next value falls back to /files", async () => {
  window.history.replaceState(
    null,
    "",
    "/login?next=" + encodeURIComponent("https://evil.example/x"),
  );
  await signIn();
  expect(leaveTo).toHaveBeenCalledWith("/files");
});

test("a safe same-origin next path keeps its query and hash", async () => {
  window.history.replaceState(
    null,
    "",
    "/login?next=" + encodeURIComponent("/files?q=report&scope=mine#row"),
  );
  await signIn();
  expect(leaveTo).toHaveBeenCalledWith("/files?q=report&scope=mine#row");
});

test.each([
  ["u1:admin", "/files?q=report&keep=1#row"],
  ["u2:admin", "/files?keep=1#row"],
  ["u1:member", "/files?keep=1#row"],
])("after %s, signing in as u1:admin goes to %s", async (last, expected) => {
  window.sessionStorage.setItem(USER_SCOPE_IDENTITY_KEY, last);
  window.history.replaceState(
    null,
    "",
    "/login?next=" + encodeURIComponent("/files?q=report&keep=1#row"),
  );
  await signIn();
  expect(leaveTo).toHaveBeenCalledWith(expected);
});

test("a referrer recovery with a suppressed referrer returns through browser history", async () => {
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
  window.history.replaceState(null, "", "/login?next=referrer");
  await signIn();
  expect(back).toHaveBeenCalledOnce();
  expect(leaveTo).not.toHaveBeenCalled();
});

test("expired=1 with storage reads throwing still renders the login form", async () => {
  window.history.replaceState(null, "", "/login?expired=1");
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new DOMException("denied", "SecurityError");
  });
  await renderPage();
  expect(await screen.findByLabelText("Username")).toBeTruthy();
  expect(screen.getByText("Session expired.")).toBeTruthy();
});

test("expired=1 prefills the last username when storage is readable", async () => {
  window.localStorage.setItem("fs.last-username", "ops-admin");
  window.history.replaceState(null, "", "/login?expired=1");
  await renderPage();
  expect(
    ((await screen.findByLabelText("Username")) as HTMLInputElement).value,
  ).toBe("ops-admin");
});

test("sign-in success with storage writes throwing still navigates", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("denied", "SecurityError");
  });
  await signIn();
  expect(leaveTo).toHaveBeenCalledWith("/files");
});
