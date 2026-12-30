import {
  ConsoleRouteError,
  focusOnNavigate,
} from "@shepherdjerred/console-client";
import type { ThemeStore } from "@shepherdjerred/console-ui";
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  parseSearchWith,
  stringifySearchWith,
  useNavigate,
  useParams,
  type RouterHistory,
} from "@tanstack/react-router";
import { z } from "zod";

import { NotFoundPage } from "./app.tsx";
import { MessageDetailPage } from "./message-detail-page.tsx";
import { OutboxPage } from "./outbox-page.tsx";
import { outboxPageChanged } from "./outbox-paging.ts";
import { outboxSearch, useOutboxSearch } from "./outbox-search.ts";
import { MailShell } from "./shell.tsx";

const MessageParamsSchema = z.object({ id: z.string() });

function OutboxRoute(): React.JSX.Element {
  const search = useOutboxSearch();
  const navigate = useNavigate();
  return (
    <OutboxPage
      search={search}
      onQueryChange={(value) => {
        // Typing replaces the history entry instead of adding one per key,
        // and a changed filter starts again at the first page.
        void navigate({
          to: "/",
          search: {
            ...search,
            q: value.length > 0 ? value : undefined,
            offset: undefined,
          },
          replace: true,
        });
      }}
      onClearFilters={() => {
        void navigate({ to: "/", search: {}, replace: true });
      }}
    />
  );
}

function MessageRoute(): React.JSX.Element {
  const params: unknown = useParams({ strict: false });
  const { id } = MessageParamsSchema.parse(params);
  return <MessageDetailPage id={id} />;
}

/**
 * Code-based routes for the outbox and a message; every search parameter is
 * validated with Zod and an invalid one is dropped (the outbox then shows
 * everything), and an unknown path is "Page not found" inside the shell.
 */
export function createMailRouter(theme: ThemeStore, history?: RouterHistory) {
  const rootRoute = createRootRoute({
    component: () => (
      <MailShell theme={theme}>
        <Outlet />
      </MailShell>
    ),
    notFoundComponent: NotFoundPage,
  });

  const outboxRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    validateSearch: outboxSearch,
    component: OutboxRoute,
  });

  const messageRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/messages/$id",
    component: MessageRoute,
  });

  const router = createRouter({
    routeTree: rootRoute.addChildren([outboxRoute, messageRoute]),
    // No JSON on top of the query-string decoder, so a value reaches its
    // schema as typed and a string is written back unquoted (`?q=1234`).
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
  // A new page of the outbox starts at its title, like a new route; a filter
  // change keeps the reader where they are.
  focusOnNavigate(router, ({ fromLocation, toLocation, pathChanged }) =>
    pathChanged ||
    outboxPageChanged(
      outboxSearch(fromLocation?.search ?? {}),
      outboxSearch(toLocation.search),
    )
      ? ["#main-heading"]
      : [],
  );
  return router;
}
