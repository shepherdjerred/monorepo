import {
  focusOnNavigate,
  searchText,
  zodSearch,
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
  useSearch,
  type RouterHistory,
} from "@tanstack/react-router";
import { z } from "zod";
import { IssueFilterTabSchema, IssueSortSchema } from "#shared/contract.ts";
import { App, NotFoundPage } from "./app.tsx";
import { IssueDetailPage } from "./issue-detail-page.tsx";
import { IssuesPage, type IssuesSearchChange } from "./issues-page.tsx";
import { OverviewPage } from "./overview-page.tsx";
import { ProjectsPage } from "./projects-page.tsx";
import { ReleasesPage } from "./releases-page.tsx";

const INBOX_SEARCH = {
  tab: IssueFilterTabSchema,
  sort: IssueSortSchema,
  q: searchText,
  release: searchText,
};

/** `/projects/$slug`: the inbox for one project (its project is the path). */
export const projectIssuesSearch = zodSearch(INBOX_SEARCH);

/** `/issues`: the inbox, optionally narrowed with `?project=`. */
export const issuesSearch = zodSearch({ ...INBOX_SEARCH, project: searchText });

/** `/releases`: `?project=` narrows the list. */
export const releasesSearch = zodSearch({ project: searchText });

const SearchRecordSchema = z.record(z.string(), z.unknown());
const IssueParamsSchema = z.object({ id: z.string() });
const IssueEventParamsSchema = IssueParamsSchema.extend({
  eventId: z.string(),
});
const ProjectParamsSchema = z.object({ slug: z.string() });

// The routes are not registered globally (declaration merging needs an
// `interface`, which the lint forbids), so a page reads its route's search and
// params loosely and validates them again here, typed.

function useValidatedSearch<T>(
  validate: (search: Record<string, unknown>) => T,
): T {
  const search: unknown = useSearch({ strict: false });
  return validate(SearchRecordSchema.parse(search));
}

function useValidatedParams<T>(schema: z.ZodType<T>): T {
  const params: unknown = useParams({ strict: false });
  return schema.parse(params);
}

function IssuesRoute(): React.JSX.Element {
  const search = useValidatedSearch(issuesSearch);
  const writeSearch = useIssuesSearchWriter();
  return <IssuesPage search={search} onSearchChange={writeSearch} />;
}

function IssueRoute(): React.JSX.Element {
  const { id } = useValidatedParams(IssueParamsSchema);
  return <IssueDetailPage issueId={id} />;
}

function IssueEventRoute(): React.JSX.Element {
  const { id, eventId } = useValidatedParams(IssueEventParamsSchema);
  return <IssueDetailPage issueId={id} selectedEventId={eventId} />;
}

function ProjectIssuesRoute(): React.JSX.Element {
  const { slug } = useValidatedParams(ProjectParamsSchema);
  const search = useValidatedSearch(projectIssuesSearch);
  const writeSearch = useIssuesSearchWriter();
  return (
    <IssuesPage
      lockedSlug={slug}
      search={search}
      onSearchChange={writeSearch}
    />
  );
}

function ReleasesRoute(): React.JSX.Element {
  const { project = "" } = useValidatedSearch(releasesSearch);
  const navigate = useNavigate();
  return (
    <ReleasesPage
      projectFilter={project}
      onProjectFilterChange={(next) => {
        void navigate({
          to: ".",
          search: { project: next.length > 0 ? next : undefined },
        });
      }}
    />
  );
}

/**
 * Writes one inbox search key; typing in the search box replaces the history
 * entry instead of adding one per keystroke.
 */
function useIssuesSearchWriter(): (change: IssuesSearchChange) => void {
  const navigate = useNavigate();
  return ({ key, value }) => {
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        [key]: value,
      }),
      replace: key === "q",
    });
  };
}

/**
 * Code-based routes for every page; each search parameter a page reads is
 * validated with Zod and an invalid one is dropped (the page falls back to
 * its default).
 */
export function createErrorsRouter(theme: ThemeStore, history?: RouterHistory) {
  const rootRoute = createRootRoute({
    component: () => (
      <App store={theme}>
        <Outlet />
      </App>
    ),
    notFoundComponent: NotFoundPage,
  });

  const overviewRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: OverviewPage,
  });

  const issuesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/issues",
    validateSearch: issuesSearch,
    component: IssuesRoute,
  });

  const issueRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/issues/$id",
    component: IssueRoute,
  });

  const issueEventRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/issues/$id/events/$eventId",
    component: IssueEventRoute,
  });

  const projectsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects",
    component: ProjectsPage,
  });

  const projectIssuesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects/$slug",
    validateSearch: projectIssuesSearch,
    component: ProjectIssuesRoute,
  });

  const releasesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/releases",
    validateSearch: releasesSearch,
    component: ReleasesRoute,
  });

  const router = createRouter({
    routeTree: rootRoute.addChildren([
      overviewRoute,
      issuesRoute,
      issueRoute,
      issueEventRoute,
      projectsRoute,
      projectIssuesRoute,
      releasesRoute,
    ]),
    // No JSON on top of the query-string decoder, so a value reaches its
    // schema as typed and a string is written back unquoted (`?q=1234`).
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
    ...(history === undefined ? {} : { history }),
  });
  focusOnNavigate(router);
  return router;
}
