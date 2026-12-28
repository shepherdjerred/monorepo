import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Link,
  type RouterHistory,
} from "@tanstack/react-router";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import type { AppRouter } from "@shepherdjerred/orange/shared/trpc-contract.ts";
import type { FeedKind } from "@shepherdjerred/orange/shared/types.ts";
import { createHnAliasRoutes } from "./hn-alias-routes.tsx";
import { PageTitle } from "./lib/page-title.tsx";
import {
  parseChronoSearch,
  parseFrontSearch,
  parseItemSearch,
  parsePageSearch,
  parseSavedSearch,
  parseSearchRoute,
  parseSettingsSearch,
  parseUserSearch,
} from "./lib/search-params.ts";
import type { HnTrpcClient } from "./lib/trpc.ts";
import { ChronoPage } from "./pages/chrono-page.tsx";
import { FeedPage } from "./pages/feed-page.tsx";
import ItemPage from "./pages/item-page.tsx";
import { RootShell, useViewerState } from "./root-shell.tsx";

// The lists and thread view are in the first script so SSR and hydration are synchronous.
const FiltersPage = queryComponent(
  "filters",
  () => import("./pages/filters-page.tsx"),
);
const FolderPage = queryComponent(
  "folder",
  () => import("./pages/folder-page.tsx"),
);
const FrontByDatePage = queryComponent(
  "front-by-date",
  () => import("./pages/front-by-date-page.tsx"),
);
const LoginPage = queryComponent(
  "login",
  () => import("./pages/login-page.tsx"),
);
const NewCommentsPage = queryComponent(
  "new-comments",
  () => import("./pages/feeds/new-comments-page.tsx"),
);
const NotesPage = queryComponent(
  "notes",
  () => import("./pages/notes-page.tsx"),
);
const SavedPage = queryComponent(
  "saved",
  () => import("./pages/saved-page.tsx"),
);
const SearchPage = queryComponent(
  "search",
  () => import("./pages/search-page.tsx"),
);
const SettingsPage = queryComponent(
  "settings",
  () => import("./pages/settings-page.tsx"),
);
const SubmitPage = queryComponent(
  "submit",
  () => import("./pages/submit-page.tsx"),
);
const UserPage = queryComponent("user", () => import("./pages/user-page.tsx"));

function HomeIndexRoute() {
  const viewer = useViewerState();
  if (viewer?.account?.preferences.defaultHome === "chrono") {
    return <ChronoPage filter={undefined} viewer={viewer} />;
  }
  return <FeedPage kind="top" page={1} viewer={viewer} />;
}

function SettingsRouteView() {
  const { tab } = settingsRoute.useSearch();
  const viewer = useViewerState();
  // A change made before the account loads would be saved only on this device.
  if (viewer === undefined) {
    return (
      <div className="hn-loading-box" role="status">
        Loading…
      </div>
    );
  }
  return <SettingsPage tab={tab ?? "general"} viewer={viewer} />;
}

function NotFoundPage() {
  return (
    <div className="hn-block">
      <PageTitle name="Page not found" />
      <h1>Page not found</h1>
      <p>
        There is nothing at this address.{" "}
        <Link to="/">Go to the top stories</Link>
      </p>
    </div>
  );
}

type HnRouterContext = {
  readonly preloadItem: (itemId: number) => void;
};

const rootRoute = createRootRouteWithContext<HnRouterContext>()({
  component: RootShell,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomeIndexRoute,
});

function createFeedRoute(
  path: "/top" | "/new" | "/best" | "/ask" | "/show" | "/jobs",
  kind: FeedKind,
) {
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path,
    validateSearch: parsePageSearch,
    component: function FeedRouteView() {
      const { page } = route.useSearch();
      const viewer = useViewerState();
      return <FeedPage key={page} kind={kind} page={page} viewer={viewer} />;
    },
  });
  return route;
}

const topRoute = createFeedRoute("/top", "top");
const newRoute = createFeedRoute("/new", "new");
const bestRoute = createFeedRoute("/best", "best");
const askRoute = createFeedRoute("/ask", "ask");
const showRoute = createFeedRoute("/show", "show");
const jobsRoute = createFeedRoute("/jobs", "jobs");

const commentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/comments",
  validateSearch: parsePageSearch,
  component: function CommentsRouteView() {
    const { page } = commentsRoute.useSearch();
    const viewer = useViewerState();
    return <NewCommentsPage key={page} page={page} viewer={viewer} />;
  },
});

const chronoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/chrono",
  validateSearch: parseChronoSearch,
  component: function ChronoRouteView() {
    const { filter } = chronoRoute.useSearch();
    const viewer = useViewerState();
    return <ChronoPage key={filter} filter={filter} viewer={viewer} />;
  },
});

const frontRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/front",
  validateSearch: parseFrontSearch,
  component: function FrontRouteView() {
    const { day, page } = frontRoute.useSearch();
    const viewer = useViewerState();
    return (
      <FrontByDatePage
        key={`${day ?? ""}/${String(page)}`}
        day={day}
        page={page}
        viewer={viewer}
      />
    );
  },
});

const itemRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/item/$id",
  validateSearch: parseItemSearch,
  // Also runs when a reader points at or touches a link to the thread.
  loader: ({ params, context }) => {
    context.preloadItem(Number(params.id));
  },
  component: function ItemRouteView() {
    const { id } = itemRoute.useParams();
    const { sort } = itemRoute.useSearch();
    const viewer = useViewerState();
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return <NotFoundPage />;
    }
    return (
      <ItemPage
        key={numericId}
        itemId={numericId}
        sort={sort}
        viewer={viewer}
      />
    );
  },
});

const userRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/user/$username",
  validateSearch: parseUserSearch,
  component: function UserRouteView() {
    const { username } = userRoute.useParams();
    const { tab, page } = userRoute.useSearch();
    const viewer = useViewerState();
    return (
      <UserPage
        key={username}
        username={username}
        tab={tab}
        page={page}
        viewer={viewer}
      />
    );
  },
});

const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/search",
  validateSearch: parseSearchRoute,
  component: function SearchRouteView() {
    const search = searchRoute.useSearch();
    const viewer = useViewerState();
    return <SearchPage search={search} viewer={viewer} />;
  },
});

const notesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/notes",
  component: function NotesRouteView() {
    const viewer = useViewerState();
    return <NotesPage viewer={viewer} />;
  },
});

const filtersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/filters",
  component: function FiltersRouteView() {
    const viewer = useViewerState();
    return <FiltersPage viewer={viewer} />;
  },
});

const folderRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/folder/$slug",
  component: function FolderRouteView() {
    const { slug } = folderRoute.useParams();
    const viewer = useViewerState();
    return <FolderPage slug={slug} viewer={viewer} />;
  },
});

const savedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/saved",
  validateSearch: parseSavedSearch,
  component: function SavedRouteView() {
    const { kind } = savedRoute.useSearch();
    const viewer = useViewerState();
    return <SavedPage kind={kind ?? "ALL"} viewer={viewer} />;
  },
});

const submitRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/submit",
  component: function SubmitRouteView() {
    const viewer = useViewerState();
    return <SubmitPage viewer={viewer} />;
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  validateSearch: parseSettingsSearch,
  component: SettingsRouteView,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: function LoginRouteView() {
    const viewer = useViewerState();
    return <LoginPage viewer={viewer} />;
  },
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  topRoute,
  newRoute,
  bestRoute,
  askRoute,
  showRoute,
  jobsRoute,
  commentsRoute,
  chronoRoute,
  frontRoute,
  itemRoute,
  userRoute,
  searchRoute,
  notesRoute,
  filtersRoute,
  folderRoute,
  savedRoute,
  submitRoute,
  settingsRoute,
  loginRoute,
  ...createHnAliasRoutes(rootRoute),
]);

export function createHnRouter(services: {
  readonly queryClient: QueryClient;
  readonly trpcClient: HnTrpcClient;
  readonly history?: RouterHistory | undefined;
  readonly ssr?: boolean | undefined;
}) {
  const { queryClient, trpcClient } = services;
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });
  const loadThread = async (id: number) => {
    try {
      await queryClient.query(trpc.items.detail.queryOptions({ id }));
    } catch {
      // The thread's page asks again and shows the failure.
    }
  };
  return createRouter({
    routeTree,
    ...(services.history === undefined ? {} : { history: services.history }),
    context: {
      preloadItem: (itemId) => {
        if (services.ssr === true) return;
        if (!Number.isInteger(itemId) || itemId <= 0) return;
        void loadThread(itemId);
      },
    },
    defaultPreload: "intent",
    scrollRestoration: services.ssr !== true,
    defaultNotFoundComponent: NotFoundPage,
  });
}

export type HnRouter = ReturnType<typeof createHnRouter>;
