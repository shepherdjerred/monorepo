import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  parseSearchWith,
  stringifySearchWith,
  useSearch,
  type RouterHistory,
} from "@tanstack/react-router";
import type { ThemeStore } from "@shepherdjerred/console-ui";
import {
  ConsoleRouteError,
  focusOnNavigate,
  searchText,
  zodSearch,
} from "@shepherdjerred/console-client";
import { z } from "zod";
import { normalizeShortSlug, RESERVED_SLUGS } from "#shared/contract.ts";
import { App } from "./app.tsx";

/**
 * `?missing=<slug>`: a go/ name that did not resolve, offered for creation.
 * `searchText` keeps a numeric name such as `go/123` as text.
 */
const missingSlugParam = searchText
  .transform((value) => normalizeShortSlug(value))
  .refine((value) => value.length > 0 && !RESERVED_SLUGS.has(value));

/** `?q=<text>`: URL-synced search filter, keeping numeric queries as text. */
const queryParam = searchText.refine((value) => value.length > 0);

/** `?kind=<kind>`: URL-synced source filter; `"all"` is represented by omitting it. */
const kindParam = z.enum(["manual", "ingress", "site", "alias"]);

/** The one route's search: `?missing=`, `?q=`, and `?kind=` when valid. */
export const directorySearch = zodSearch({
  missing: missingSlugParam,
  q: queryParam,
  kind: kindParam,
});
const SearchParamsSchema = z.record(z.string(), z.unknown());

function DirectoryPage({ theme }: { readonly theme: ThemeStore }) {
  // The route already validated the search; parsing it again types it here
  // without registering the router globally (declaration merging needs an
  // `interface`, which the lint forbids).
  const search: unknown = useSearch({ strict: false });
  const { missing, q, kind } = directorySearch(
    SearchParamsSchema.parse(search),
  );
  return (
    <App
      theme={theme}
      missingSlug={missing ?? null}
      query={q ?? ""}
      kindFilter={kind ?? "all"}
    />
  );
}

/**
 * The server answers an unknown `go/<slug>` with the SPA shell at that path.
 * Rewrite it to the one route, `/?missing=<slug>`, before the router starts.
 */
export function missingSlugUrl(
  pathname: string,
  search: string,
): string | null {
  if (pathname === "/" || pathname === "/index.html") return null;
  let rawSegment = pathname.replaceAll(/^\/+|\/+$/gu, "");
  try {
    rawSegment = decodeURIComponent(rawSegment);
  } catch {
    // Keep the raw path when percent-decoding fails.
  }
  const params = new URLSearchParams(search);
  if (!params.has("missing")) params.set("missing", rawSegment);
  return `/?${params.toString()}`;
}

/** One route, `/`, whose search carries `?missing=`. */
export function createGolinkRouter(theme: ThemeStore, history?: RouterHistory) {
  const rootRoute = createRootRoute({ component: Outlet });
  const directoryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    validateSearch: directorySearch,
    component: () => <DirectoryPage theme={theme} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([directoryRoute]),
    // Plain text both ways, as in Charts and CI cache: no JSON parsing on top
    // of the query-string decoder, and a string is written back unquoted.
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router);
  return router;
}
