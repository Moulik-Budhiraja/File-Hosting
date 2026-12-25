"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { Icon } from "./icons";

/** Where a menu opens: beside a control, or at the pointer. */
export type MenuAnchor =
  | { kind: "point"; x: number; y: number }
  | {
      kind: "box";
      rect: Pick<DOMRect, "left" | "right" | "top" | "bottom">;
      align?: "start" | "end" | "side";
      /** As wide as the box. */
      fill?: boolean;
    };

export function anchorTo(
  element: Element,
  align: "start" | "end" | "side" = "start",
): MenuAnchor {
  return { kind: "box", rect: element.getBoundingClientRect(), align };
}

const EDGE = 8;

function place(menu: HTMLElement, anchor: MenuAnchor): void {
  menu.style.maxHeight = "";
  if (anchor.kind === "box" && anchor.fill)
    menu.style.width = `${anchor.rect.right - anchor.rect.left}px`;
  if (anchor.kind === "box" && anchor.align !== "side") {
    // Stays clear of the control it belongs to, and scrolls if it has to.
    const { rect } = anchor;
    const room = Math.max(window.innerHeight - rect.bottom, rect.top);
    const most = Math.max(240, room - EDGE - 6);
    if (menu.offsetHeight > most) menu.style.maxHeight = `${most}px`;
  }
  const { offsetWidth: width, offsetHeight: height } = menu;
  let left: number;
  let top: number;
  if (anchor.kind === "point") {
    left = anchor.x;
    top = anchor.y;
    if (left + width > window.innerWidth - EDGE) left -= width;
  } else {
    const { rect, align } = anchor;
    if (align === "side") {
      left = rect.right + EDGE;
      top = rect.top;
      if (left + width > window.innerWidth - EDGE) left = rect.left;
    } else {
      left = align === "end" ? rect.right - width : rect.left;
      top = rect.bottom + 6;
      if (top + height > window.innerHeight - EDGE && rect.top - height > EDGE)
        top = rect.top - height - 6;
    }
  }
  menu.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - width - EDGE))}px`;
  menu.style.top = `${Math.max(EDGE, Math.min(top, window.innerHeight - height - EDGE))}px`;
}

const ITEMS =
  'input, a[href], [role^="menuitem"]:not([disabled]), [role="option"]:not([disabled])';

/** Tab goes round inside a panel, as it does in a dialog. */
function stayInside(panel: HTMLElement, event: React.KeyboardEvent): void {
  const stops = Array.from(
    panel.querySelectorAll<HTMLElement>("button, input, a[href]"),
  ).filter((each) => each.tabIndex >= 0 && each.offsetParent !== null);
  const first = stops[0];
  const last = stops.at(-1);
  const now = document.activeElement;
  if (event.shiftKey ? now === first || now === panel : now === last) {
    event.preventDefault();
    (event.shiftKey ? last : first)?.focus();
  }
}

export function Menu({
  label,
  anchor,
  onClose,
  children,
  className = "",
  role = "menu",
}: {
  label: string;
  anchor: MenuAnchor;
  onClose: () => void;
  children: React.ReactNode;
  className?: string;
  role?: "menu" | "dialog";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Runs after every render: a menu that swaps its contents changes size.
  useLayoutEffect(() => {
    if (ref.current) place(ref.current, anchor);
  });

  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const menu = ref.current;
    const field = menu?.classList.contains("menu-panel")
      ? null
      : menu?.querySelector<HTMLElement>("input");
    (field ?? menu)?.focus();
    return () => {
      // Leave focus alone when closing already moved it somewhere useful.
      if (
        document.activeElement === document.body ||
        menu?.contains(document.activeElement)
      )
        previous?.focus?.({ preventScroll: true });
    };
  }, []);

  const ground = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const isOutside = (target: EventTarget | null) =>
      !ref.current?.contains(target as Node);
    const onPointerDown = (event: PointerEvent) => {
      // A press on the ground only ends as a click. Closing any sooner would
      // hand that click to whatever is under it.
      if (
        isOutside(event.target) &&
        (event.target !== ground.current || event.button !== 0)
      )
        closeRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !isOutside(event.target)) return;
      event.stopPropagation();
      event.preventDefault();
      closeRef.current();
    };
    const onResize = () => closeRef.current();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const onKeyDown = useCallback((event: React.KeyboardEvent) => {
    event.stopPropagation();
    // One with fields and choices is moved through like a page.
    const panel = ref.current?.classList.contains("menu-panel");
    if (event.key === "Escape" || (event.key === "Tab" && !panel)) {
      event.preventDefault();
      closeRef.current();
      return;
    }
    if (panel) {
      if (event.key === "Tab") stayInside(ref.current!, event);
      return;
    }
    const step =
      event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const items = Array.from(
      ref.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [],
    );
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      at === -1
        ? step === 1
          ? 0
          : items.length - 1
        : (at + step + items.length) % items.length;
    items[next]!.focus();
  }, []);

  return createPortal(
    <>
      <div
        ref={ground}
        className="menu-ground"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      />
      <div
        ref={ref}
        role={role}
        aria-label={label}
        className={`menu ${className}`}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onContextMenu={(event) => event.preventDefault()}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}

interface MenuItemProps {
  children: React.ReactNode;
  onSelect: () => void;
  /** Shown on the right: a shortcut, or a hint that more follows. */
  hint?: React.ReactNode;
  danger?: boolean;
  /** Set for choices. The chosen one carries a check mark. */
  checked?: boolean;
  /** Several choices can be on at once. */
  multiple?: boolean;
}

export function MenuItem({
  children,
  onSelect,
  hint,
  danger = false,
  checked,
  multiple = false,
}: MenuItemProps) {
  const choice = checked !== undefined;
  return (
    <button
      type="button"
      role={
        choice ? (multiple ? "menuitemcheckbox" : "menuitemradio") : "menuitem"
      }
      aria-checked={choice ? checked : undefined}
      aria-keyshortcuts={
        typeof hint === "string" ? hint.replace("⌘", "Meta+") : undefined
      }
      tabIndex={-1}
      className={`menu-item${danger ? " menu-item-danger" : ""}`}
      onClick={onSelect}
      onPointerMove={(event) => {
        if (event.pointerType === "mouse")
          event.currentTarget.focus({ preventScroll: true });
      }}
    >
      {typeof children === "string" ? (
        <span className="side-item-text">{children}</span>
      ) : (
        children
      )}
      {checked ? <Icon name="check" size={18} /> : null}
      {hint ? (
        <span className="menu-key" aria-hidden="true">
          {hint}
        </span>
      ) : null}
    </button>
  );
}
