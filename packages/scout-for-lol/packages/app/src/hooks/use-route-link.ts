import type { MouseEvent } from "react";
import { useHref, useNavigate } from "react-router";
import { followInApp } from "#src/hooks/use-spa-link.ts";

/** `href` and `onClick` for design-system links that the router takes over. */
export function useRouteLink(): (to: string) => {
  href: string;
  onClick: (event: MouseEvent<HTMLAnchorElement>) => void;
} {
  const navigate = useNavigate();
  const base = useHref("/");
  return (to) => ({
    href: `${base.replace(/\/$/, "")}${to}`,
    onClick: (event) => {
      followInApp(event, navigate, to);
    },
  });
}
