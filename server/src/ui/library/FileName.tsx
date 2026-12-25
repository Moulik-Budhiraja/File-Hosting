"use client";

import { useEffect } from "react";

import { charactersOf, plainSpaces, splitName } from "@/lib/names";

/**
 * Where a name is shortened, the browser leaves up to a letter's width empty
 * after the dots, which reads as a space. This closes that gap.
 */
export function useClosedNames(
  list: React.RefObject<HTMLElement | null>,
  changed: unknown,
): void {
  useEffect(() => {
    const root = list.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    const close = () => {
      const starts = Array.from(
        root.querySelectorAll<HTMLElement>(".name-start:not(:last-child)"),
      );
      for (const start of starts) start.style.maxWidth = "";
      const cut = starts.flatMap((start) =>
        start.scrollWidth > start.clientWidth
          ? { start, room: start.clientWidth }
          : [],
      );
      if (!cut[0]) return;
      const style = getComputedStyle(cut[0].start);
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      for (const { start, room } of cut) {
        const text = charactersOf(start.textContent ?? "");
        let used = 0;
        for (let length = text.length - 1; length > 0; length -= 1) {
          used = context.measureText(
            `${text.slice(0, length).join("")}…`,
          ).width;
          if (used <= room) break;
        }
        if (used <= room) start.style.maxWidth = `${Math.ceil(used + 0.5)}px`;
      }
    };
    const observer = new ResizeObserver(close);
    observer.observe(root);
    close();
    return () => observer.disconnect();
  }, [list, changed]);
}

/** Marks what a search matched. */
export function Highlight({ text, needle }: { text: string; needle: string }) {
  if (!needle) return <>{text}</>;
  const at = plainSpaces(text)
    .toLocaleLowerCase("en-US")
    .indexOf(needle.toLocaleLowerCase("en-US"));
  if (at === -1) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <b>{text.slice(at, at + needle.length)}</b>
      {text.slice(at + needle.length)}
    </>
  );
}

export function FileName({
  name,
  needle = "",
}: {
  name: string;
  needle?: string;
}) {
  if (needle && plainSpaces(name).toLocaleLowerCase("en-US").includes(needle))
    return (
      <span className="name name-searched" title={name} dir="auto">
        <span className="name-start">
          <Highlight text={name} needle={needle} />
        </span>
      </span>
    );
  const [start, end] = splitName(name);
  return (
    <span className="name" title={name} dir="auto">
      <span className="name-start">{start}</span>
      {end ? <span className="name-end">{end}</span> : null}
    </span>
  );
}
