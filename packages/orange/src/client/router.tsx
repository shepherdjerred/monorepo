import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
} from "@tanstack/react-router";
import { z } from "zod";
import {
  ChronoFilterSchema,
  SearchQueryInputSchema,
  type SearchQueryInput,
} from "@shepherdjerred/orange/shared/types.ts";
import { PageTitle } from "./lib/page-title.tsx";
import { ChronoPage } from "./pages/chrono-page.tsx";
import { FeedPage } from "./pages/feed-page.tsx";
import { FiltersPage } from "./pages/filters-page.tsx";
import { FolderPage } from "./pages/folder-page.tsx";
import { FrontByDatePage } from "./pages/front-by-date-page.tsx";
import { ItemPage } from "./pages/item-page.tsx";
import { LoginPage } from "./pages/login-page.tsx";
import { NotesPage } from "./pages/notes-page.tsx";
import { SavedPage } from "./pages/saved-page.tsx";
import { SearchPage } from "./pages/search-page.tsx";
import { SettingsPage } from "./pages/settings-page.tsx";
import { SubmitPage } from "./pages/submit-page.tsx";
import { UserPage } from "./pages/user-page.tsx";
import {
  DEFAULT_SEARCH_ROUTE,
  RootShell,
  useViewerState,
} from "./root-shell.tsx";

const PageSearchSchema = z.object({
  page: z.coerce.number().int().min(1).max(20).default(1),
});

const ChronoSearchSchema = z.object({
  filter: ChronoFilterSchema.optional(),
});

const FrontSearchSchema = z.object({
  day: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/u)
    .optional(),
  page: z.coerce.number().int().min(1).max(10).default(1),
});

const SearchRouteSchema = SearchQueryInputSchema;

function parsePageSearch(search: Record<string, unknown>) {
  const result = PageSearchSchema.safeParse(search);
  return result.success ? result.data : { page: 1 };
}

function parseChronoSearch(search: Record<string, unknown>) {
  const result = ChronoSearchSchema.safeParse(search);
  return result.success ? result.data : { filter: undefined };
}

function parseFrontSearch(search: Record<string, unknown>) {
  const dayResult = FrontSearchSchema.shape.day.safeParse(search["day"]);
  const pageResult = FrontSearchSchema.shape.page.safeParse(search["page"]);
  return {
    day: dayResult.success ? dayResult.data : undefined,
    page: pageResult.success ? pageResult.data : 1,
  };
}

function parseSearchRoute(search: Record<string, unknown>): SearchQueryInput {
  const result = SearchRouteSchema.safeParse(search);
  return result.success ? result.data : DEFAULT_SEARCH_ROUTE;
}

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

const rootRoute = createRootRoute({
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

const userRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/user/$username",
  component: function UserRouteView() {
    const { username } = userRoute.useParams();
    const viewer = useViewerState();
    return <UserPage key={username} username={username} viewer={viewer} />;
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
  component: function SavedRouteView() {
    const viewer = useViewerState();
    return <SavedPage viewer={viewer} />;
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

export function createHnRouter() {
  return createRouter({
    routeTree,
    scrollRestoration: true,
    defaultNotFoundComponent: NotFoundPage,
  });
}

export type HnRouter = ReturnType<typeof createHnRouter>;
