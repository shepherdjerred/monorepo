import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  parseSearchWith,
  stringifySearchWith,
  useMatches,
  useParams,
  type RouterHistory,
} from "@tanstack/react-router";
import {
  ConsoleRouteError,
  focusOnNavigate,
  useRouteSearch,
} from "@shepherdjerred/console-client";
import type { ThemeStore } from "@shepherdjerred/console-ui";
import { z } from "zod";
import { EntriesPage, FeedsPage, NotFoundPage } from "./app.tsx";
import { parseFeedIdParam, type Route } from "./model.ts";
import { categorySearch, entriesSearch } from "./search.ts";
import { FeedsLayout } from "./sidebar.tsx";

const CategoryParamsSchema = z.object({
  category: z.string().min(1),
});

const FeedParamsSchema = z.object({
  feedId: z.string(),
});

const SearchRecordSchema = z.record(z.string(), z.unknown());

function routeFromMatch(match: {
  readonly routeId: string;
  readonly params: unknown;
  readonly search: unknown;
}): Route | undefined {
  switch (match.routeId) {
    case "/":
      return { kind: "entries", view: "unread" };
    case "/all":
      return { kind: "entries", view: "all" };
    case "/starred":
      return { kind: "entries", view: "starred" };
    case "/auto-read":
      return { kind: "entries", view: "auto-read" };
    case "/feeds":
      return { kind: "feeds" };
    case "/category/$category": {
      const parsed = CategoryParamsSchema.safeParse(match.params);
      if (!parsed.success) return undefined;
      const category = parsed.data.category;
      const searchParsed = SearchRecordSchema.safeParse(match.search);
      const validated = searchParsed.success
        ? categorySearch(searchParsed.data)
        : { view: undefined };
      return {
        kind: "entries",
        view: validated.view === "all" ? "all" : "unread",
        category,
      };
    }
    case "/feed/$feedId": {
      const parsed = FeedParamsSchema.safeParse(match.params);
      if (!parsed.success) return undefined;
      const feedId = parseFeedIdParam(parsed.data.feedId);
      return feedId === undefined
        ? undefined
        : { kind: "entries", view: "all", feedId };
    }
    default:
      return undefined;
  }
}

function RootLayout({ theme }: { readonly theme: ThemeStore }) {
  const matches = useMatches();
  const activeMatch = matches.at(-1);
  const route =
    activeMatch === undefined ? undefined : routeFromMatch(activeMatch);
  return (
    <FeedsLayout theme={theme} route={route}>
      <Outlet />
    </FeedsLayout>
  );
}

function CategoryRoutePage() {
  const params: unknown = useParams({ strict: false });
  const parsed = CategoryParamsSchema.safeParse(params);
  const { view } = useRouteSearch(categorySearch);
  if (!parsed.success) return <NotFoundPage />;
  const category = parsed.data.category;
  return (
    <EntriesPage
      key={`category:${category}`}
      route={{
        kind: "entries",
        view: view === "all" ? "all" : "unread",
        category,
      }}
    />
  );
}

function FeedRoutePage() {
  const params: unknown = useParams({ strict: false });
  const parsed = FeedParamsSchema.safeParse(params);
  const feedId = parsed.success
    ? parseFeedIdParam(parsed.data.feedId)
    : undefined;
  if (feedId === undefined) return <NotFoundPage />;
  return (
    <EntriesPage
      key={`feed:${String(feedId)}`}
      route={{ kind: "entries", view: "all", feedId }}
    />
  );
}

/**
 * Feeds' code-based TanStack Router tree. Every route preserves the existing
 * console URLs and validates query parameters with `zodSearch`.
 */
export function createFeedsRouter(theme: ThemeStore, history?: RouterHistory) {
  const rootRoute = createRootRoute({
    component: () => <RootLayout theme={theme} />,
    notFoundComponent: NotFoundPage,
  });

  const unreadRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    validateSearch: entriesSearch,
    component: () => (
      <EntriesPage key="unread" route={{ kind: "entries", view: "unread" }} />
    ),
  });

  const allRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/all",
    validateSearch: entriesSearch,
    component: () => (
      <EntriesPage key="all" route={{ kind: "entries", view: "all" }} />
    ),
  });

  const starredRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/starred",
    validateSearch: entriesSearch,
    component: () => (
      <EntriesPage key="starred" route={{ kind: "entries", view: "starred" }} />
    ),
  });

  const autoReadRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/auto-read",
    validateSearch: entriesSearch,
    component: () => (
      <EntriesPage
        key="auto-read"
        route={{ kind: "entries", view: "auto-read" }}
      />
    ),
  });

  const categoryRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/category/$category",
    validateSearch: categorySearch,
    component: CategoryRoutePage,
  });

  const feedRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/feed/$feedId",
    validateSearch: entriesSearch,
    component: FeedRoutePage,
  });

  const feedsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/feeds",
    component: FeedsPage,
  });

  const router = createRouter({
    routeTree: rootRoute.addChildren([
      unreadRoute,
      allRoute,
      starredRoute,
      autoReadRoute,
      categoryRoute,
      feedRoute,
      feedsRoute,
    ]),
    notFoundMode: "root",
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    defaultErrorComponent: ConsoleRouteError,
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router);
  return router;
}
