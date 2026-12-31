import type { ComponentProps } from "react";
import { Link, useLocation, type AnyRouter } from "@tanstack/react-router";
import { keepsCurrentClient } from "@shepherdjerred/storm-stats/shared/next/pages.ts";

const SITE = "https://stats.ts-mc.net";

/** Whether an address is a page of this client, not another site or a file. */
export function isSitePage(href: string): boolean {
  if (!/^\/(?!\/)/u.test(href)) return false;
  const { pathname } = new URL(href, SITE);
  return !pathname.startsWith("/api/") && !keepsCurrentClient(pathname);
}

/**
 * A link that opens the redesigned site's pages without a page load, and
 * everything else as a plain link. The shared React parts use it too.
 *
 * A link to exactly the current address is marked current. For a section that
 * stays current on the pages below it, pass `aria-current`.
 */
export function SiteLink({
  href,
  ...anchor
}: Omit<ComponentProps<"a">, "target">) {
  const pathname = useLocation({ select: (location) => location.pathname });
  if (href === undefined || !isSitePage(href))
    return <a href={href} {...anchor} />;
  return (
    // Hrefs come from data and the shared parts, so they are resolved against
    // the live router instead of being checked as routes here.
    <Link<AnyRouter, string, string>
      href={href}
      activeOptions={{ exact: true, includeSearch: true, includeHash: true }}
      activeProps={{}}
      // A filter or a section of the same page keeps the reader's place.
      resetScroll={new URL(href, SITE).pathname !== pathname}
      {...anchor}
    />
  );
}
