import { focusOnNavigate } from "@shepherdjerred/console-client";
import {
  createRootRoute,
  createRoute,
  createRouter,
  parseSearchWith,
  stringifySearchWith,
  type RouterHistory,
} from "@tanstack/react-router";
import { App, NotFound, ROUTE } from "./app.tsx";
import { BoardPage } from "./pages/board.tsx";
import { FocusedPage } from "./pages/focused.tsx";
import { InboxPage } from "./pages/inbox.tsx";
import { OutlinePage } from "./pages/outline.tsx";
import { boardSearch, focusedSearch, inboxSearch } from "./search.ts";

/**
 * Code-based routes for the inbox, a board (canvas and outline) and the
 * focused view. Every search parameter is validated with Zod and an invalid
 * one is dropped; an unknown path is "Page not found" inside the shell.
 */
export function createArtifactsRouter(history?: RouterHistory) {
  const rootRoute = createRootRoute({
    component: App,
    notFoundComponent: NotFound,
  });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: ROUTE.inbox,
      validateSearch: inboxSearch,
      component: InboxPage,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: ROUTE.focused,
      validateSearch: focusedSearch,
      component: FocusedPage,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: ROUTE.board,
      validateSearch: boardSearch,
      component: BoardPage,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: ROUTE.outline,
      component: OutlinePage,
    }),
  ]);
  const router = createRouter({
    routeTree,
    // No JSON on top of the query-string decoder, so a value reaches its
    // schema as typed and a string is written back unquoted (`?v=2`).
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router);
  return router;
}
