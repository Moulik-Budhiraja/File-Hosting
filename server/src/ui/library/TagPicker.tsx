"use client";

import { useMemo, useRef, useState } from "react";

import { hasTag } from "@/lib/file-actions";
import type { FileMetadata, TagSummary } from "@/lib/types";
import { MenuItem } from "@/ui/Menu";

/** Finds tags by name, best match first. */
export function findTags(tags: TagSummary[], text: string): TagSummary[] {
  const needle = text.trim().toLocaleLowerCase("en-US");
  if (!needle) return tags;
  const rank = (name: string) => {
    const lower = name.toLocaleLowerCase("en-US");
    // The exact tag has to win: Enter takes the first one.
    if (lower === needle) return 0;
    const at = lower.indexOf(needle);
    return at === -1 ? Infinity : at === 0 ? 1 : 2;
  };
  return tags
    .filter((tag) => rank(tag.name) !== Infinity)
    .sort((a, b) => rank(a.name) - rank(b.name));
}

export function tagProblem(tag: string): string | null {
  if (tag.includes(",")) return "Tags can't contain commas.";
  if (new TextEncoder().encode(tag).length > 64) return "That tag is too long.";
  return null;
}

/** A menu body that turns tags on and off for one or more files. */
export function TagPicker({
  files,
  tags,
  onChange,
}: {
  files: FileMetadata[];
  tags: TagSummary[];
  onChange: (operation: "add" | "remove", tag: string) => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const typed = text.trim();
  const found = useMemo(() => {
    const chosen = tags.filter((tag) =>
      files.some((file) => hasTag(file, tag.name)),
    );
    const rest = tags.filter((tag) => !chosen.includes(tag));
    return findTags([...chosen, ...rest], typed).slice(0, 50);
    // Chosen tags stay where they were while the menu is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tags, typed]);
  const exists = tags.some(
    (tag) =>
      tag.name.toLocaleLowerCase("en-US") === typed.toLocaleLowerCase("en-US"),
  );
  const problem = tagProblem(typed);
  const toggle = (tag: string) =>
    onChange(files.every((file) => hasTag(file, tag)) ? "remove" : "add", tag);
  return (
    <>
      <input
        ref={input}
        className="input menu-input"
        placeholder="Find or add a tag"
        aria-label="Find or add a tag"
        value={text}
        maxLength={64}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !typed) return;
          event.preventDefault();
          if (exists) toggle(found[0]?.name ?? typed);
          else if (problem) return;
          else onChange("add", typed);
          setText("");
        }}
      />
      <div className="menu-scroll">
        {found.map((tag) => (
          <MenuItem
            key={tag.name}
            multiple
            checked={files.every((file) => hasTag(file, tag.name))}
            onSelect={() => toggle(tag.name)}
          >
            {tag.name}
          </MenuItem>
        ))}
        {typed && !exists ? (
          problem ? (
            <p className="menu-label field-error">{problem}</p>
          ) : (
            <MenuItem
              onSelect={() => {
                onChange("add", typed);
                setText("");
                input.current?.focus();
              }}
            >
              {`Create “${typed}”`}
            </MenuItem>
          )
        ) : null}
      </div>
    </>
  );
}
