"use client";

import { useAuth } from "@/lib/auth-context";
import { currentHref, navigate } from "@/lib/location";

export type SettingsSection = "account" | "keys" | "users" | "system";

export const SETTINGS: Array<{
  key: SettingsSection;
  label: string;
  adminOnly?: boolean;
}> = [
  { key: "account", label: "Account" },
  { key: "keys", label: "API keys" },
  { key: "users", label: "People", adminOnly: true },
  { key: "system", label: "Storage", adminOnly: true },
];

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
        // A link to the page that is already here leads to its top.
        if (href === currentHref()) window.scrollTo(0, 0);
        else navigate(href);
      }}
    />
  );
}

/** What a settings page can do. Its name is in the list beside it. */
export function PageHead({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="page-head">
      <h1 className="visually-hidden">{title}</h1>
      {children}
    </header>
  );
}

export function SettingsFrame({
  active,
  children,
}: {
  active: SettingsSection;
  children: React.ReactNode;
}) {
  const { isAdmin } = useAuth();
  return (
    <div className="settings">
      <nav className="settings-nav" aria-label="Settings">
        <ul>
          {SETTINGS.filter((item) => !item.adminOnly || isAdmin).map((item) => (
            <li key={item.key}>
              <NavLink
                className="settings-tab steady"
                data-text={item.label}
                href={`/${item.key}`}
                aria-current={item.key === active ? "page" : undefined}
              >
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <main className="settings-body">{children}</main>
    </div>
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
