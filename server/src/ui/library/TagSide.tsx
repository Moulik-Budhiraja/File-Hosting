"use client";

import { useMemo, useState } from "react";

import { useAuth } from "@/lib/auth-context";
import {
  defaultMine,
  libraryHref,
  type LibraryQuery,
} from "@/lib/library-query";
import type { LibrarySummary } from "@/lib/types";
import { NavLink, Side } from "@/ui/ConsoleShell";
import { Icon } from "@/ui/icons";
import { anchorTo, Menu, type MenuAnchor } from "@/ui/Menu";

import { findTags } from "./TagPicker";

// Enough to cover current work. The rest are one click away and searchable.
const RECENT = 12;

const number = new Intl.NumberFormat("en-US");

function TagLink({
  name,
  count,
  href,
  active,
  onPick,
  onHint,
}: {
  name: string;
  count: number;
  href: string;
  active: boolean;
  onPick: () => void;
  onHint?: () => void;
}) {
  return (
    <NavLink
      className="side-item"
      href={href}
      aria-current={active ? "page" : undefined}
      onClick={onPick}
      onPointerEnter={onHint}
      onFocus={onHint}
      data-tag={name}
    >
      <span className="side-item-text" title={name}>
        {name}
      </span>
      <span className="side-count">{number.format(count)}</span>
    </NavLink>
  );
}

export function TagSide({
  query,
  summary,
  open,
  onClose,
  onHint,
}: {
  query: LibraryQuery;
  summary: LibrarySummary | null;
  open: boolean;
  onClose: () => void;
  /** The pointer is on a tag, so its files are likely wanted next. */
  onHint: (query: LibraryQuery) => void;
}) {
  const { user, role } = useAuth();
  const [all, setAll] = useState<MenuAnchor | null>(null);
  const [text, setText] = useState("");
  // On a phone the search sits in the drawer itself, above the tags.
  const [drawerText, setDrawerText] = useState("");
  const typed = drawerText.trim();
  const base: LibraryQuery = { ...query, q: "", tag: null, untagged: false };
  const tags = summary?.tags ?? [];
  const current = query.tag?.toLocaleLowerCase("en-US") ?? null;
  const isCurrent = (name: string) =>
    name.toLocaleLowerCase("en-US") === current;
  const recent = tags.slice(0, tags.length > RECENT + 1 ? RECENT : undefined);
  // The open tag is always listed, even when it is not a recent one.
  const opened = tags.find((tag) => isCurrent(tag.name));
  const shown =
    opened && !recent.includes(opened) ? [...recent, opened] : recent;
  const found = useMemo(
    () =>
      all
        ? findTags(
            [...tags].sort((a, b) => a.name.localeCompare(b.name)),
            text,
          )
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, summary, text],
  );
  const inDrawer = typed ? findTags(tags, typed) : [];
  const closeAll = () => {
    setAll(null);
    setText("");
    setDrawerText("");
  };
  const tagLink = (name: string, count: number) => {
    const target = { ...base, tag: name };
    return (
      <TagLink
        name={name}
        count={count}
        href={libraryHref(target, role)}
        active={isCurrent(name)}
        onPick={() => {
          closeAll();
          onClose();
        }}
        onHint={() => onHint(target)}
      />
    );
  };
  return (
    <Side
      label="Files"
      open={open}
      onClose={onClose}
      foot={
        <NavLink className="side-item side-account" href="/account">
          <span className="avatar" aria-hidden="true">
            {user.username.slice(0, 1)}
          </span>
          <span className="side-item-text">{user.username}</span>
          <span className="side-gear">
            <Icon name="settings" />
          </span>
          <span className="visually-hidden">,</span>
          <span className="side-settings">Settings</span>
        </NavLink>
      }
    >
      {tags.length > 0 ? (
        <div className="search phone-only side-search">
          <Icon name="search" size={18} />
          <input
            className="input"
            type="search"
            placeholder="Find a tag"
            aria-label="Find a tag"
            value={drawerText}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="go"
            onChange={(event) => setDrawerText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              // Focus returns to the menu button, which would take this same
              // key press as a click and open the drawer again.
              event.preventDefault();
              event.currentTarget
                .closest(".side")
                ?.querySelector<HTMLElement>("[data-tag]")
                ?.click();
            }}
          />
        </div>
      ) : null}
      {typed ? (
        <ul className="side-list">
          {inDrawer.map((tag) => (
            <li key={tag.name}>{tagLink(tag.name, tag.count)}</li>
          ))}
          {inDrawer.length === 0 ? (
            <li className="menu-label muted">No tags match</li>
          ) : null}
        </ul>
      ) : null}
      <ul className="side-list" hidden={typed !== ""}>
        <li>
          <NavLink
            className="side-item"
            href={libraryHref(base, role)}
            aria-current={!query.tag && !query.untagged ? "page" : undefined}
            onClick={onClose}
          >
            {base.mine && defaultMine(role) ? "My files" : "All files"}
            {summary ? (
              <span className="side-count">{number.format(summary.count)}</span>
            ) : null}
          </NavLink>
        </li>
      </ul>
      {tags.length > 0 && !typed ? (
        <>
          <p className="label side-label">Tags</p>
          <ul className="side-list">
            {shown.map((tag) => (
              <li key={tag.name}>{tagLink(tag.name, tag.count)}</li>
            ))}
            {summary?.untagged ? (
              <li>
                <TagLink
                  name="Untagged"
                  count={summary.untagged.count}
                  href={libraryHref({ ...base, untagged: true }, role)}
                  active={query.untagged}
                  onPick={onClose}
                  onHint={() => onHint({ ...base, untagged: true })}
                />
              </li>
            ) : null}
            {recent.length < tags.length ? (
              <li>
                <button
                  type="button"
                  className="side-item"
                  aria-haspopup="dialog"
                  aria-expanded={all !== null}
                  onClick={(event) =>
                    setAll(anchorTo(event.currentTarget, "side"))
                  }
                >
                  <span className="side-more">All tags</span>
                  <span className="side-count">
                    {number.format(tags.length)}
                  </span>
                </button>
              </li>
            ) : null}
          </ul>
        </>
      ) : null}
      {all ? (
        <Menu
          label="All tags"
          role="dialog"
          anchor={all}
          onClose={closeAll}
          className="menu-tags"
        >
          <div className="search">
            <Icon name="search" size={18} />
            <input
              className="input"
              placeholder="Find a tag"
              aria-label="Find a tag"
              value={text}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                document
                  .querySelector<HTMLElement>(".menu-tags [data-tag]")
                  ?.click();
              }}
            />
          </div>
          <ul className="menu-scroll">
            {found.map((tag) => (
              <li key={tag.name}>{tagLink(tag.name, tag.count)}</li>
            ))}
            {found.length === 0 ? (
              <li className="menu-label muted">No tags match</li>
            ) : null}
          </ul>
        </Menu>
      ) : null}
    </Side>
  );
}
