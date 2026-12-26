import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Link,
} from "@tanstack/react-router";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import type { AppRouter } from "@shepherdjerred/orange/shared/trpc-contract.ts";
import type { SavedKind } from "@shepherdjerred/orange/shared/types.ts";
import { PageTitle } from "./lib/page-title.tsx";
import {
  parseChronoSearch,
  parseFrontSearch,
  parsePageSearch,
  parseSearchRoute,
} from "./lib/search-params.ts";
import type { HnTrpcClient } from "./lib/trpc.ts";
import { ChronoPage } from "./pages/chrono-page.tsx";
import { FeedPage } from "./pages/feed-page.tsx";
import { RootShell, useViewerState } from "./root-shell.tsx";

// The lists are in the first script. Other pages load when they are opened.
const loadItemPage = () => import("./pages/item-page.tsx");
const ItemPage = queryComponent("item", loadItemPage);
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
  const viewer = useViewerState();
  // A change made before the account loads would be saved only on this device.
  if (viewer === undefined) {
    return (
      <div className="hn-loading-box" role="status">
        Loading…
      </div>
    );
  }
  return <SettingsPage viewer={viewer} />;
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

const topRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/top",
  validateSearch: parsePageSearch,
  component: function TopRouteView() {
    const { page } = topRoute.useSearch();
    const viewer = useViewerState();
    return <FeedPage key={page} kind="top" page={page} viewer={viewer} />;
  },
});

const newRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/new",
  validateSearch: parsePageSearch,
  component: function NewRouteView() {
    const { page } = newRoute.useSearch();
    const viewer = useViewerState();
    return <FeedPage key={page} kind="new" page={page} viewer={viewer} />;
  },
});

const bestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/best",
  validateSearch: parsePageSearch,
  component: function BestRouteView() {
    const { page } = bestRoute.useSearch();
    const viewer = useViewerState();
    return <FeedPage key={page} kind="best" page={page} viewer={viewer} />;
  },
});

const askRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/ask",
  validateSearch: parsePageSearch,
  component: function AskRouteView() {
    const { page } = askRoute.useSearch();
    const viewer = useViewerState();
    return <FeedPage key={page} kind="ask" page={page} viewer={viewer} />;
  },
});

const showRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/show",
  validateSearch: parsePageSearch,
  component: function ShowRouteView() {
    const { page } = showRoute.useSearch();
    const viewer = useViewerState();
    return <FeedPage key={page} kind="show" page={page} viewer={viewer} />;
  },
});

const jobsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/jobs",
  validateSearch: parsePageSearch,
  component: function JobsRouteView() {
    const { page } = jobsRoute.useSearch();
    const viewer = useViewerState();
    return <FeedPage key={page} kind="jobs" page={page} viewer={viewer} />;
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
  // Also runs when a reader points at or touches a link to the thread.
  loader: ({ params, context }) => {
    context.preloadItem(Number(params.id));
  },
  component: function ItemRouteView() {
    const { id } = itemRoute.useParams();
    const viewer = useViewerState();
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return <NotFoundPage />;
    }
    return <ItemPage key={numericId} itemId={numericId} viewer={viewer} />;
  },
});

const USER_TABS = [
  "replies",
  "threads",
  "comments",
  "submissions",
  "upvoted",
  "hidden",
] as const;

const userRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/user/$username",
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    readonly tab: (typeof USER_TABS)[number] | undefined;
    readonly page: number;
  } => {
    const rawTab = search["tab"];
    const tab = USER_TABS.find((t) => t === rawTab);
    const parsedPage = Number(search["page"]);
    const page =
      Number.isInteger(parsedPage) && parsedPage >= 1 && parsedPage <= 51
        ? parsedPage
        : 1;
    return { tab, page };
  },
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
  validateSearch: (
    search: Record<string, unknown>,
  ): { readonly kind: SavedKind | undefined } => {
    const raw = search["kind"];
    const kind: SavedKind | undefined =
      raw === "BOOKMARK" || raw === "HN_FAVORITE" ? raw : undefined;
    return { kind };
  },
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
]);

export function createHnRouter(services: {
  readonly queryClient: QueryClient;
  readonly trpcClient: HnTrpcClient;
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
    context: {
      preloadItem: (itemId) => {
        void loadItemPage();
        if (!Number.isInteger(itemId) || itemId <= 0) return;
        void loadThread(itemId);
      },
    },
    defaultPreload: "intent",
    scrollRestoration: true,
    defaultNotFoundComponent: NotFoundPage,
  });
}

export type HnRouter = ReturnType<typeof createHnRouter>;
