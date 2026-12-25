import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  claimHistory,
  goUp,
  InitialHrefContext,
  navigate,
  splitHref,
  useHref,
} from "./location";

function Where() {
  return <p>at {useHref()}</p>;
}

async function goBack() {
  await act(async () => {
    window.history.back();
    // The browser goes back a moment later. The page keeps the event it sends
    // then to itself.
    await new Promise((done) => setTimeout(done, 20));
  });
}

beforeEach(() => window.history.replaceState(null, "", "/files"));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("a new address shows everywhere at once and can be gone back from", async () => {
  const steps = window.history.length;
  render(
    <>
      <Where />
      <Where />
    </>,
  );
  act(() => navigate("/files?tag=bcu"));
  expect(screen.getAllByText("at /files?tag=bcu")).toHaveLength(2);
  expect(window.location.search).toBe("?tag=bcu");
  expect(window.history.length).toBe(steps + 1);

  await goBack();
  expect(screen.getAllByText("at /files")).toHaveLength(2);
});

test("replacing, or going where you already are, adds no step to go back through", () => {
  render(<Where />);
  const steps = window.history.length;
  act(() => navigate("/files?q=a", { replace: true }));
  act(() => navigate("/files?q=ab", { replace: true }));
  act(() => navigate("/files?q=ab"));
  expect(screen.getByText("at /files?q=ab")).toBeTruthy();
  expect(window.history.length).toBe(steps);
});

test("many changes at once show right away, and reach the address bar in steps", () => {
  // Safari throws at the hundredth in ten seconds.
  vi.useFakeTimers();
  render(<Where />);
  const written = vi.spyOn(History.prototype, "replaceState");
  for (let count = 1; count <= 300; count += 1) {
    act(() => navigate(`/files?q=${count}`, { replace: true }));
    expect(screen.getByText(`at /files?q=${count}`)).toBeTruthy();
    vi.advanceTimersByTime(33);
  }
  expect(written.mock.calls.length).toBeLessThan(75);
  vi.advanceTimersByTime(400);
  expect(window.location.search).toBe("?q=300");
  // The last one is also there when something else is opened straight after.
  for (let count = 1; count <= 30; count += 1)
    act(() => navigate(`/files?q=b${count}`, { replace: true }));
  act(() => navigate("/files?sel=x", { above: true }));
  expect(window.location.search).toBe("?sel=x");
});

test("a browser that refuses to change its address is asked again", () => {
  vi.useFakeTimers();
  render(<Where />);
  vi.spyOn(History.prototype, "replaceState").mockImplementationOnce(() => {
    throw new DOMException("too many", "SecurityError");
  });
  act(() => navigate("/files?q=a", { replace: true }));
  expect(screen.getByText("at /files?q=a")).toBeTruthy();
  expect(window.location.search).toBe("");
  vi.advanceTimersByTime(1_000);
  expect(window.location.search).toBe("?q=a");
});

test("leaving something opened here goes back, otherwise it moves on", async () => {
  render(<Where />);
  const back = vi.spyOn(window.history, "back").mockReturnValue();
  act(() => navigate("/files?sel=a", { above: true }));
  act(() => navigate("/files?sel=b", { replace: true, above: true }));
  act(() => goUp("/files"));
  expect(back).toHaveBeenCalledOnce();
  window.history.replaceState(null, "", "/files?sel=b");
  act(() => goUp("/files"));
  expect(back).toHaveBeenCalledOnce();
  expect(window.location.search).toBe("");
});

test("going back never shows what someone else searched for or opened", async () => {
  render(<Where />);
  expect(claimHistory("ada:admin")).toBe(false);
  act(() => navigate("/files?q=payslip"));
  act(() => navigate("/files?q=payslip&sel=a", { above: true }));
  // Someone else signs in on another tab.
  expect(claimHistory("sam:member")).toBe(true);
  act(() => navigate("/files", { replace: true }));
  expect(claimHistory("sam:member")).toBe(false);
  await goBack();
  expect(window.location.search).toBe("");
  expect(screen.getByText("at /files")).toBeTruthy();
  // What they open themselves can be gone back to.
  act(() => navigate("/files?q=mine"));
  act(() => navigate("/account"));
  await goBack();
  expect(screen.getByText("at /files?q=mine")).toBeTruthy();
});

test("what an address points at within the page stays", () => {
  window.history.replaceState(null, "", "/files?q=a#part");
  claimHistory("ada:admin");
  expect(window.location.search + window.location.hash).toBe("?q=a#part");
});

test("the first HTML is drawn for the address the server was asked for", () => {
  const html = renderToString(
    <InitialHrefContext.Provider value="/keys?scope=mine">
      <Where />
    </InitialHrefContext.Provider>,
  );
  expect(html).toContain("/keys?scope=mine");
});

test("an address splits into its page and its parameters", () => {
  expect(splitHref("/files").path).toBe("/files");
  const { path, params } = splitHref("/files?q=what%3F&tag=a");
  expect(path).toBe("/files");
  expect(params.get("q")).toBe("what?");
  expect(params.get("tag")).toBe("a");
});
