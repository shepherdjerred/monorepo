import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  parseSearchWith,
  stringifySearchWith,
  useNavigate,
  useSearch,
  type RouterHistory,
} from "@tanstack/react-router";
import type { ThemeStore } from "@shepherdjerred/console-ui";
import {
  ConsoleRouteError,
  focusOnNavigate,
} from "@shepherdjerred/console-client";
import { z } from "zod";
import { App } from "./app.tsx";
import { validateCacheSearch } from "./search.ts";

const SearchParamsSchema = z.record(z.string(), z.unknown());

function CachePage({ theme }: { readonly theme: ThemeStore }) {
  // The route already validated the search; parsing it again types it here
  // without registering the router globally (as Go link does).
  const search: unknown = useSearch({ strict: false });
  const navigate = useNavigate();
  return (
    <App
      theme={theme}
      search={validateCacheSearch(SearchParamsSchema.parse(search))}
      onSearchChange={(next) => {
        // `.` keeps the current path; the whole search is replaced.
        void navigate({ to: ".", search: next, replace: true });
      }}
    />
  );
}

/**
 * One route whose search carries `ns`, `q` and `fixture`. The server answers
 * every unknown path with this page, so the route matches any path (`$`) and
 * keeps it, as the page did before it had a router.
 */
export function createCacheRouter(theme: ThemeStore, history?: RouterHistory) {
  const rootRoute = createRootRoute({ component: Outlet });
  const cacheRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "$",
    validateSearch: validateCacheSearch,
    component: () => <CachePage theme={theme} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([cacheRoute]),
    // Plain text both ways: no JSON parsing on top of the query-string
    // decoder, and a string is written as typed, never quoted.
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router);
  return router;
}
