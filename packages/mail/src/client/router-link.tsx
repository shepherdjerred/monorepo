import type { RenderLinkProps } from "@shepherdjerred/console-ui";
import { Link, type AnyRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";

/** Resolves a relative href; never fetched. */
const BASE = "http://mail.invalid";

/**
 * Splits a console href (`/?status=failed`) into the router's path and
 * search, since TanStack Router takes them apart.
 */
export function splitHref(href: string): {
  readonly to: string;
  readonly search: Record<string, string>;
} {
  const url = new URL(href, BASE);
  return { to: url.pathname, search: Object.fromEntries(url.searchParams) };
}

export type MailLinkProps = {
  readonly href: string;
  readonly className?: string | undefined;
  readonly "aria-current"?: "page" | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly children: ReactNode;
};

/**
 * A router link. The router marks it current only on an exact match of path
 * and search, so the back link to `/` is never current on a message page;
 * the sidebar also passes its own `aria-current` (a status or sender stays
 * current while a search narrows the list).
 */
export function MailLink({
  href,
  className,
  "aria-current": ariaCurrent,
  onClick,
  children,
}: MailLinkProps): React.JSX.Element {
  const { to, search } = splitHref(href);
  return (
    // `AnyRouter`: the routes are not registered globally, so the link
    // resolves against the live router.
    <Link<AnyRouter, string, string>
      to={to}
      search={search}
      activeOptions={{ exact: true, includeSearch: true }}
      // No `active` class: console-ui styles `[aria-current="page"]`.
      activeProps={{}}
      {...(className === undefined ? {} : { className })}
      {...(ariaCurrent === undefined ? {} : { "aria-current": ariaCurrent })}
      {...(onClick === undefined ? {} : { onClick })}
    >
      {children}
    </Link>
  );
}

/** Draws console-ui links (back link, sidebar rows) with the router. */
export function routerLink(props: RenderLinkProps): React.JSX.Element {
  return <MailLink {...props} />;
}
