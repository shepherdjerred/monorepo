import { Link, createRoute, useNavigate } from "@tanstack/react-router";
import {
  useQuery,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { prefetchRouteQuery, queries } from "#client/queries.ts";
import { PageHeader } from "#client/components/page-header.tsx";
import { DeploymentTable } from "#client/components/deployment-table.tsx";
import { catalogNames } from "#client/components/catalog-name.tsx";
import { OlderLink } from "#client/components/pager.tsx";
import { BuildTable } from "#client/artifacts.tsx";
import { ApprovalQueue } from "#client/model/approval-queue.tsx";
import { useNow, zoneLabel } from "#client/components/time.tsx";
import { ActivityList, ActivityScope } from "./activity/activity-list.tsx";
import { foldActivity } from "./activity/activity-fold.ts";
import { catalogServices } from "./catalog-filter.ts";
import {
  ACTION_MAX,
  ACTOR_MAX,
  ENTITY_MAX,
  QUALIFICATIONS,
  STATUSES,
  activityFilters,
  artifactFilters,
  deploymentFilters,
  type Search,
} from "./list-filters.ts";
import {
  CatalogOptions,
  ENVIRONMENT_OPTIONS,
  FilterForm,
  FilterProblems,
  ListPanel,
  ResultSummary,
  submitted,
  SERVICE_OPTIONS,
  isFiltered,
} from "./list-page.tsx";
import {
  ActivitySearchSchema,
  ArtifactSearchSchema,
  DeploymentSearchSchema,
  formSearch,
} from "./search-schemas.ts";
import { Route as rootRoute, RouteError } from "./root.tsx";
import { RouteData } from "./route-data.tsx";

/**
 * The catalog a service or environment filter resolves against. Without it a
 * filter still works by exact id, so a failed read never blocks the list.
 */
function needsCatalog(search: Search) {
  return search["service"] !== undefined || search["environment"] !== undefined;
}

function useCatalog(search: Search = {}) {
  const state = Loaded.fromQuery(useQuery(queries.grid()));
  return {
    services: Loaded.getOrElse(Loaded.map(state, catalogServices), []),
    loading: needsCatalog(search) && state.status === "loading",
  };
}

/** Start name resolution on hover when the catalog is not in cache yet. */
function prefetchCatalog(client: QueryClient, search: Search) {
  const options = queries.grid();
  const catalog = client.getQueryData(options.queryKey);
  if (catalog === undefined && needsCatalog(search)) {
    void prefetchRouteQuery(client, options);
    return null;
  }
  return catalogServices(catalog);
}

type ListPath = "/deployments" | "/artifacts" | "/activity";

function CatalogResults<Item>({
  to,
  search,
  loading,
  problems,
  query,
  noun,
  children,
}: {
  to: "/deployments" | "/artifacts";
  search: Search;
  loading: boolean;
  problems: readonly string[];
  query: UseQueryResult<{ items: Item[]; nextCursor: string | null }>;
  noun: [string, string];
  children: (items: Item[]) => ReactNode;
}) {
  if (loading) {
    return (
      <LoadingBlock values={{ catalog: Loaded.loading() }}>
        {() => null}
      </LoadingBlock>
    );
  }
  if (problems.length > 0)
    return <FilterProblems problems={problems} clearTo={to} />;
  return (
    <RouteData query={query}>
      {({ items, nextCursor }) => (
        <>
          <ResultSummary
            count={items.length}
            noun={noun}
            filtered={isFiltered(search)}
            older={search["cursor"] !== undefined}
            more={nextCursor !== null}
            problems={[]}
            clearTo={to}
          />
          {items.length > 0 && children(items)}
          <OlderLink to={to} search={search} cursor={nextCursor} />
        </>
      )}
    </RouteData>
  );
}

/** A refused list read offers to start again without its cursor or filters. */
function ListError({ to, query }: { to: ListPath; query: UseQueryResult }) {
  return (
    <RouteError
      error={query.error}
      onRetry={() => {
        void query.refetch();
      }}
      recovery={
        <Link to={to} search={{}}>
          Clear filters and paging
        </Link>
      }
    />
  );
}

function DeploymentsPage() {
  const search = deploymentsRoute.useSearch();
  const navigate = useNavigate({ from: deploymentsRoute.fullPath });
  const { services, loading } = useCatalog(search);
  const filters = deploymentFilters(search, services);
  const query = useQuery({
    ...queries.deployments(filters.query),
    enabled: !loading && filters.problems.length === 0,
  });
  if (!loading && filters.problems.length === 0 && query.isLoadingError)
    return <ListError to="/deployments" query={query} />;
  return (
    <>
      <PageHeader
        title="Deployments"
        description="Every deployment request, newest first."
      />
      <ListPanel heading="Deployment history">
        <FilterForm
          label="Filter deployments"
          onSearch={(form) => {
            void navigate({
              search: DeploymentSearchSchema.parse(
                submitted(form, (values) =>
                  deploymentFilters(values, services),
                ),
              ),
            });
          }}
        >
          <CatalogOptions services={services} environments />
          <label>
            Service
            <input
              name="service"
              list={SERVICE_OPTIONS}
              autoComplete="off"
              defaultValue={search.service ?? ""}
            />
          </label>
          <label>
            Environment
            <input
              name="environment"
              list={ENVIRONMENT_OPTIONS}
              autoComplete="off"
              defaultValue={search.environment ?? ""}
            />
          </label>
          <label>
            Status
            <select name="status" defaultValue={search.status ?? ""}>
              <option value="">Any status</option>
              {STATUSES.map((status) => (
                <option key={status.value} value={status.value}>
                  {status.label}
                </option>
              ))}
            </select>
          </label>
        </FilterForm>
        <CatalogResults
          to="/deployments"
          search={search}
          loading={loading}
          problems={filters.problems}
          query={query}
          noun={["deployment", "deployments"]}
        >
          {(items) => (
            <DeploymentTable
              deployments={items}
              empty="No deployments match these filters."
              names={catalogNames(services)}
            />
          )}
        </CatalogResults>
      </ListPanel>
    </>
  );
}

const deploymentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/deployments",
  validateSearch: DeploymentSearchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) => {
    const services = prefetchCatalog(context.queryClient, deps);
    if (services === null) return;
    const filters = deploymentFilters(deps, services);
    if (filters.problems.length === 0)
      void prefetchRouteQuery(
        context.queryClient,
        queries.deployments(filters.query),
      );
  },
  component: DeploymentsPage,
});

function ApprovalsPage() {
  const query = useQuery(queries.approvals());
  const { services } = useCatalog();
  // The waiting deployments' list rows carry their set revision's number.
  const waiting = useQuery(
    queries.deployments({ status: "awaiting_approval" }),
  ).data;
  return (
    <RouteData query={query}>
      {(data) => (
        <>
          <PageHeader
            title="Approvals"
            description="Review the exact selection before it reaches production."
          />
          <ApprovalQueue
            items={data}
            services={services}
            revisions={waiting?.items ?? []}
          />
        </>
      )}
    </RouteData>
  );
}

const approvalsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/approvals",
  loader: ({ context }) => {
    void prefetchRouteQuery(context.queryClient, queries.approvals());
    void prefetchRouteQuery(context.queryClient, queries.grid());
  },
  component: ApprovalsPage,
});

function ArtifactsPage() {
  const search = artifactsRoute.useSearch();
  const navigate = useNavigate({ from: artifactsRoute.fullPath });
  const { services, loading } = useCatalog(search);
  const filters = artifactFilters(search, services);
  const query = useQuery({
    ...queries.builds(filters.query),
    enabled: !loading && filters.problems.length === 0,
  });
  if (!loading && filters.problems.length === 0 && query.isLoadingError)
    return <ListError to="/artifacts" query={query} />;
  return (
    <>
      <PageHeader
        title="Artifacts"
        description="Builds, their qualification, and the immutable artifacts they published."
      />
      <ListPanel
        heading="Build qualification"
        aside={
          <span className="muted">
            CI verification determines release eligibility
          </span>
        }
      >
        <FilterForm
          label="Filter builds"
          onSearch={(form) => {
            void navigate({
              search: ArtifactSearchSchema.parse(
                submitted(form, (values) => artifactFilters(values, services)),
              ),
            });
          }}
        >
          <CatalogOptions services={services} />
          <label>
            Service
            <input
              name="service"
              list={SERVICE_OPTIONS}
              autoComplete="off"
              defaultValue={search.service ?? ""}
            />
          </label>
          <label>
            Qualification
            <select name="status" defaultValue={search.status ?? ""}>
              <option value="">Any</option>
              {QUALIFICATIONS.map((qualification) => (
                <option key={qualification.value} value={qualification.value}>
                  {qualification.label}
                </option>
              ))}
            </select>
          </label>
        </FilterForm>
        <CatalogResults
          to="/artifacts"
          search={search}
          loading={loading}
          problems={filters.problems}
          query={query}
          noun={["build", "builds"]}
        >
          {(items) => (
            <BuildTable builds={items} names={catalogNames(services)} />
          )}
        </CatalogResults>
      </ListPanel>
    </>
  );
}

const artifactsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/artifacts",
  validateSearch: ArtifactSearchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) => {
    const services = prefetchCatalog(context.queryClient, deps);
    if (services === null) return;
    const filters = artifactFilters(deps, services);
    if (filters.problems.length === 0)
      void prefetchRouteQuery(
        context.queryClient,
        queries.builds(filters.query),
      );
  },
  component: ArtifactsPage,
});

function ActivityPage() {
  const search = activityRoute.useSearch();
  const navigate = useNavigate({ from: activityRoute.fullPath });
  const filters = activityFilters(search);
  const { services } = useCatalog();
  const query = useQuery({
    ...queries.activity(filters.query),
    enabled: filters.problems.length === 0,
  });
  const now = useNow();
  if (filters.problems.length === 0 && query.isLoadingError)
    return <ListError to="/activity" query={query} />;
  return (
    <>
      <PageHeader
        title="Activity"
        description={`The audit trail of every Delivery decision and result. Times are ${zoneLabel(now)}.`}
      />
      <ListPanel heading="Audit trail">
        <FilterForm
          label="Filter activity"
          onSearch={(form) => {
            void navigate({
              search: ActivitySearchSchema.parse(formSearch(form)),
            });
          }}
        >
          <ActivityScope search={search} />
          <label>
            Action prefix
            <input
              name="action"
              maxLength={ACTION_MAX}
              defaultValue={search.action ?? ""}
              placeholder="deployment."
            />
          </label>
          <label>
            Actor
            <input
              name="actor"
              maxLength={ACTOR_MAX}
              defaultValue={search.actor ?? ""}
            />
          </label>
          <label>
            Entity
            <input
              name="entity"
              maxLength={ENTITY_MAX}
              defaultValue={search.entity ?? ""}
            />
          </label>
        </FilterForm>
        {filters.problems.length > 0 ? (
          <FilterProblems problems={filters.problems} clearTo="/activity" />
        ) : (
          <RouteData query={query}>
            {({ items, nextCursor }) => {
              // One row can fold multiple events. Show both counts.
              const rows = foldActivity(items).length;
              return (
                <>
                  <ResultSummary
                    count={rows}
                    noun={
                      rows === items.length
                        ? ["event", "events"]
                        : ["row", "rows"]
                    }
                    entries={{
                      count: items.length,
                      noun: ["event", "events"],
                      folded: "steps and repeats folded",
                    }}
                    filtered={isFiltered(search)}
                    older={search.cursor !== undefined}
                    more={nextCursor !== null}
                    problems={[]}
                    clearTo="/activity"
                  />
                  {items.length > 0 && (
                    <ActivityList entries={items} services={services} />
                  )}
                  <OlderLink
                    to="/activity"
                    search={search}
                    cursor={nextCursor}
                  />
                </>
              );
            }}
          </RouteData>
        )}
      </ListPanel>
    </>
  );
}

const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/activity",
  validateSearch: ActivitySearchSchema,
  loaderDeps: ({ search }) => search,
  loader: ({ context, deps }) => {
    const filters = activityFilters(deps);
    if (filters.problems.length === 0)
      void prefetchRouteQuery(
        context.queryClient,
        queries.activity(filters.query),
      );
  },
  component: ActivityPage,
});

export const listRoutes = [
  deploymentsRoute,
  approvalsRoute,
  artifactsRoute,
  activityRoute,
];
