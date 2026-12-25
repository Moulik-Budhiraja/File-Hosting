"use client";

import { useEffect } from "react";

import { useAuth } from "@/lib/auth-context";
import { makeEarlyClick } from "@/lib/early-click";

import { NavLink } from "./ConsoleShell";

export type Place = "files" | "tags" | "settings";

/** The same row over every page: where you are, a search, and what to do. */
export function TopBar({
  place,
  filesHref = "/files",
  search,
  children,
}: {
  place: Place;
  /** The library as it was left, for coming back from settings. */
  filesHref?: string;
  search?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { user } = useAuth();
  // Every page has this row, and its buttons work once this runs.
  useEffect(makeEarlyClick, []);
  return (
    <header className="topbar">
      <div className="topbar-start">
        <NavLink className="mark" href="/files" aria-label="All files" />
        <nav className="topbar-tabs" aria-label="Main">
          <NavLink
            className="topbar-tab steady"
            data-text="Files"
            href={filesHref}
            aria-current={place === "files" ? "page" : undefined}
          >
            Files
          </NavLink>
          <NavLink
            className="topbar-tab steady"
            data-text="Tags"
            href="/tags"
            aria-current={place === "tags" ? "page" : undefined}
          >
            Tags
          </NavLink>
        </nav>
      </div>
      {search}
      <div className="topbar-end">
        {children}
        <NavLink
          className="avatar"
          href="/account"
          aria-label="Settings"
          title={`Signed in as ${user.username}`}
          aria-current={place === "settings" ? "page" : undefined}
        >
          {user.username.slice(0, 1)}
        </NavLink>
      </div>
    </header>
  );
}
