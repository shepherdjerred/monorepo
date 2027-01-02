import type { MouseEvent } from "react";
import { useHref, useNavigate, type NavigateFunction } from "react-router";

type SpaLinkProps = {
  href: string;
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
};

/** Takes a plain click over, leaving new-tab clicks to the browser. */
export function followInApp(
  event: MouseEvent<HTMLAnchorElement>,
  navigate: NavigateFunction,
  to: string,
): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  void navigate(to);
}

/**
 * `href` and `onClick` for a design-system row that renders its own anchor.
 *
 * The row keeps a real `href` (the router's basename included), so opening it
 * in a new tab or copying the link works. A plain click is taken over by the
 * router instead of reloading the page.
 */
export function useSpaLink(to: string): SpaLinkProps {
  const href = useHref(to);
  const navigate = useNavigate();
  return {
    href,
    onClick(event) {
      followInApp(event, navigate, to);
    },
  };
}
