import type { RenderLinkProps } from "@shepherdjerred/console-ui";
import { Link, type AnyRouter } from "@tanstack/react-router";
import type { ComponentProps } from "react";

/** An app href (`/issues?tab=regressed`) as the path and search a router link takes. */
export function splitHref(href: string): {
  readonly to: string;
  readonly search: Record<string, string>;
} {
  const url = new URL(href, "http://errors.invalid");
  return { to: url.pathname, search: Object.fromEntries(url.searchParams) };
}

export type AppLinkProps = Omit<ComponentProps<"a">, "href" | "target"> & {
  readonly href: string;
};

/**
 * A client-side link to an app path, query string included. Only a link to
 * exactly the current page (path and search) is marked `aria-current`.
 */
export function AppLink({ href, ...anchor }: AppLinkProps): React.JSX.Element {
  const { to, search } = splitHref(href);
  return (
    // `AnyRouter`: the routes are not registered globally, so the href is
    // resolved against the live router rather than checked at compile time.
    <Link<AnyRouter, string, string>
      to={to}
      search={search}
      activeOptions={{ exact: true, includeSearch: true }}
      activeProps={{}}
      {...anchor}
    />
  );
}

/** console-ui's `renderLink` (sidebar, back link) drawn with `AppLink`. */
export function routerLink({
  href,
  className,
  "aria-current": ariaCurrent,
  children,
}: RenderLinkProps): React.JSX.Element {
  return (
    <AppLink
      href={href}
      className={className}
      {...(ariaCurrent === undefined ? {} : { "aria-current": ariaCurrent })}
    >
      {children}
    </AppLink>
  );
}
