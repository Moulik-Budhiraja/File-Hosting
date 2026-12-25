"use client";

import { createContext, useContext, useEffect, useRef } from "react";

import { useAuth } from "@/lib/auth-context";
import { makeEarlyClick } from "@/lib/early-click";
import { navigate } from "@/lib/location";

import { Icon } from "./icons";

export type SettingsSection = "account" | "keys" | "users" | "system";

const SETTINGS: Array<{
  key: SettingsSection;
  label: string;
  adminOnly?: boolean;
}> = [
  { key: "account", label: "Account" },
  { key: "keys", label: "API keys" },
  { key: "users", label: "People", adminOnly: true },
  { key: "system", label: "Storage", adminOnly: true },
];

/** Opens the sidebar on a phone, where it is a drawer. */
export const SideContext = createContext<() => void>(() => undefined);

interface NavLinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
}

/** A real link that switches the view in place for a plain click. */
export function NavLink({ href, onClick, ...props }: NavLinkProps) {
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        navigate(href);
      }}
    />
  );
}

export function PageHead({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}) {
  const openSide = useContext(SideContext);
  // Every page has a head, and its buttons work once this runs.
  useEffect(makeEarlyClick, []);
  return (
    <header className="page-head">
      <button
        type="button"
        className="icon-button phone-only"
        aria-label="Menu"
        onClick={openSide}
      >
        <Icon name="menu" />
      </button>
      <h1 title={title}>{title}</h1>
      {children}
    </header>
  );
}

export function Side({
  label,
  open,
  onClose,
  children,
  foot,
}: {
  label: string;
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
  foot?: React.ReactNode;
}) {
  const drawer = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    drawer.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close.current();
    };
    // On a wider screen the sidebar is always there and nothing is covered.
    const onResize = () => {
      if (window.innerWidth > 768) close.current();
    };
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);
  return (
    <>
      <nav
        ref={drawer}
        className="side"
        aria-label={label}
        data-open={open}
        tabIndex={open ? -1 : undefined}
      >
        <div className="side-scroll">{children}</div>
        {foot ? <div className="side-foot">{foot}</div> : null}
      </nav>
      {open ? <div className="side-scrim" onClick={onClose} /> : null}
    </>
  );
}

export function SettingsSide({
  active,
  filesHref,
  open,
  onClose,
}: {
  active: SettingsSection;
  filesHref: string;
  open: boolean;
  onClose: () => void;
}) {
  const { isAdmin } = useAuth();
  return (
    <Side label="Settings" open={open} onClose={onClose}>
      <NavLink className="side-back" href={filesHref} onClick={onClose}>
        <Icon name="back" />
        Files
      </NavLink>
      <ul className="side-list">
        {SETTINGS.filter((item) => !item.adminOnly || isAdmin).map((item) => (
          <li key={item.key}>
            <NavLink
              className="side-item"
              href={`/${item.key}`}
              aria-current={item.key === active ? "page" : undefined}
              onClick={onClose}
            >
              {item.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </Side>
  );
}

export function AdminGate({ children }: { children: React.ReactNode }) {
  const { isAdmin } = useAuth();
  if (isAdmin) return <>{children}</>;
  return (
    <div className="state" role="alert">
      <h1>Admin account required.</h1>
      <NavLink href="/files">Go back</NavLink>
    </div>
  );
}
