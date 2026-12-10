import type { MouseEvent, ReactNode } from "react";
import { navigate } from "@shepherdjerred/storm-stats/client/router.ts";

export type SpaLinkProps = {
  readonly href: string;
  readonly className?: string | undefined;
  readonly ariaCurrent?: "page" | undefined;
  readonly children: ReactNode;
  readonly onNavigate?: (() => void) | undefined;
};

/** A click that should navigate in-app: unhandled, primary, no modifiers. */
export function isPlainPrimaryClick(event: {
  readonly defaultPrevented: boolean;
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

export function SpaLink({
  href,
  className,
  ariaCurrent,
  children,
  onNavigate,
}: SpaLinkProps) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>): void {
    if (!isPlainPrimaryClick(event)) {
      return;
    }
    event.preventDefault();
    const fromPath = globalThis.location.pathname;
    navigate(href);
    // A new page starts reading and tabbing from the top of the content, as
    // a full page load would; links within a page (pages, sorts) keep focus.
    if (globalThis.location.pathname !== fromPath) {
      document
        .querySelector<HTMLElement>("#storm-content")
        ?.focus({ preventScroll: true });
    }
    if (onNavigate !== undefined) {
      onNavigate();
    }
  }

  return (
    <a
      href={href}
      className={className}
      aria-current={ariaCurrent}
      onClick={handleClick}
    >
      {children}
    </a>
  );
}
