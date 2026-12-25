import { act, fireEvent } from "@testing-library/react";
import { useEffect } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

let page: HTMLElement;
let leave: () => void;

beforeEach(() => {
  page = document.body.appendChild(document.createElement("div"));
});
afterEach(() => {
  leave();
  page.remove();
});

/** A page as the server sends it, and a way to start it. */
async function arrive() {
  // Each page load has its own.
  vi.resetModules();
  const { clickWasHeard, makeEarlyClick } = await import("./early-click");
  const pressed = vi.fn();
  function Part() {
    useEffect(makeEarlyClick, []);
    return (
      <div onClickCapture={(event) => clickWasHeard(event.nativeEvent)}>
        <a href="#there">Link</a>
        <button type="button" onClick={pressed}>
          <span>Press</span>
        </button>
      </div>
    );
  }
  page.innerHTML = renderToString(<Part />);
  // The inline script does this. The browser tests run the real one.
  const keep = (event: MouseEvent) => void (window.earlyClick = event);
  window.addEventListener("click", keep, true);
  const start = async () => {
    const root = await act(async () => hydrateRoot(page, <Part />));
    leave = () => {
      act(() => root.unmount());
      window.removeEventListener("click", keep, true);
    };
  };
  return { pressed, start };
}

test("a button pressed before the page has started is pressed once it has", async () => {
  const { pressed, start } = await arrive();
  fireEvent.click(page.querySelector("span")!);
  fireEvent.click(page.querySelector("span")!);
  expect(pressed).not.toHaveBeenCalled();
  await start();
  expect(pressed).toHaveBeenCalledOnce();
});

test("later clicks are heard once, and never again by the next part", async () => {
  const { pressed, start } = await arrive();
  await start();
  expect(pressed).not.toHaveBeenCalled();
  fireEvent.click(page.querySelector("button")!);
  expect(pressed).toHaveBeenCalledOnce();
  expect(window.earlyClick).toBeUndefined();
});

test("a link is left alone, because it worked already", async () => {
  const { pressed, start } = await arrive();
  const link = page.querySelector("a")!;
  const followed = vi.spyOn(link, "click");
  fireEvent.click(link);
  await start();
  expect(followed).not.toHaveBeenCalled();
  expect(pressed).not.toHaveBeenCalled();
});
