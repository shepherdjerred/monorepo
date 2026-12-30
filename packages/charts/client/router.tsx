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
import { validateCatalogSearch } from "./model.ts";

const SearchParamsSchema = z.record(z.string(), z.unknown());

function CatalogPage({ theme }: { readonly theme: ThemeStore }) {
  // The route already validated the search; parsing it again types it here
  // without registering the router globally (as Go link does).
  const search: unknown = useSearch({ strict: false });
  const navigate = useNavigate();
  return (
    <App
      theme={theme}
      search={validateCatalogSearch(SearchParamsSchema.parse(search))}
      onSearchChange={(next) => {
        // `.` keeps the current path; the whole search is replaced.
        void navigate({ to: ".", search: next, replace: true });
      }}
    />
  );
}

/**
 * One route whose search carries the catalog filter (`kind`), query (`q`),
 * first-render expanded rows (`expand`) and demo data (`fixture`). The server
 * answers every unknown path with this page, so the route matches any path
 * (`$`) and keeps it, as the page did before it had a router.
 */
export function createChartsRouter(theme: ThemeStore, history?: RouterHistory) {
  const rootRoute = createRootRoute({ component: Outlet });
  const catalogRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "$",
    validateSearch: validateCatalogSearch,
    component: () => <CatalogPage theme={theme} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([catalogRoute]),
    // No JSON on top of the query-string decoder, so `?q="x"` or `?q=[1]`
    // reaches the schema as typed, and a string is written back unquoted.
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router);
  return router;
}
