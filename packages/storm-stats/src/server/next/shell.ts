import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  keepsCurrentClient,
  matchNextPage,
  nextPageTitle,
} from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { serverRedirect } from "@shepherdjerred/storm-stats/shared/next/redirects.ts";
import {
  isValidSpaRoute,
  matchSpaPath,
  spaPageTitle,
  staticPageTitle,
} from "@shepherdjerred/storm-stats/shared/routes.ts";

export const CURRENT_SHELL = "index.html";
export const NEXT_SHELL = "next.html";

/** What the site answers for a page address. */
export type PageResponse =
  | { readonly kind: "redirect"; readonly location: string }
  | {
      readonly kind: "page";
      readonly file: typeof CURRENT_SHELL | typeof NEXT_SHELL;
      readonly found: boolean;
      readonly title: string;
      /**
       * The current client is standing in for a page the redesign has not
       * replaced, so its links to other pages must load the new site.
       */
      readonly standsIn: boolean;
    };

export function resolvePage(options: {
  readonly pathname: string;
  readonly search: string;
  readonly viewer: ViewerRole;
  readonly redesign: boolean;
}): PageResponse {
  const { pathname, search, viewer, redesign } = options;
  if (redesign && !keepsCurrentClient(pathname)) {
    const location = serverRedirect({ pathname, search });
    if (location !== null) return { kind: "redirect", location };
    const page = matchNextPage(pathname);
    // A staff page doesn't exist on the public listener, its name included.
    const found = page !== null && (!page.staff || viewer === "staff");
    return {
      kind: "page",
      file: NEXT_SHELL,
      found,
      title: found ? nextPageTitle(pathname) : staticPageTitle("not-found"),
      standsIn: false,
    };
  }
  // A 404 is titled as one, so a staff page's name never reaches the public
  // listener.
  const found = isValidSpaRoute(pathname, viewer);
  return {
    kind: "page",
    file: CURRENT_SHELL,
    found,
    title: found
      ? spaPageTitle(matchSpaPath(pathname))
      : staticPageTitle("not-found"),
    standsIn: redesign,
  };
}

/** Marks the current client's page as standing in (see `PageResponse`). */
export function markStandIn(html: string): string {
  return html.replace("<html ", '<html data-stats-redesign="" ');
}
