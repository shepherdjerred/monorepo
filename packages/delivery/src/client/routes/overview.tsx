import { createRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { FigureStrip, State } from "@shepherdjerred/console-ui";
import { RouteData } from "#client/routes/route-data.tsx";
import {
  GridEnvironmentStatusSchema,
  type HubGrid,
} from "#shared/hub/hub-contract.ts";
import { prefetchRouteQuery, queries } from "#client/queries.ts";
import {
  ATTENTION_COLLAPSE_AFTER,
  AttentionPanel,
} from "#client/components/attention-panel.tsx";
import { OverviewPanels } from "#client/components/overview-panels.tsx";
import { PageHeader } from "#client/components/page-header.tsx";
import { statusLabel } from "#client/components/status.tsx";
import {
  FilterForm,
  FilterInput,
  FilterProblems,
  FilterSelect,
} from "./list-page.tsx";
import {
  plainChoices,
  problemsOf,
  resolveChoice,
  unknownFilters,
} from "./catalog-filter.ts";
import { kindPanels, overviewFigures } from "./overview-model.ts";
import { PipelineSearchSchema, formSearch } from "./search-schemas.ts";
import { Route as rootRoute } from "./root.tsx";

function OverviewPage() {
  const query = useQuery(queries.grid());
  return (
    <RouteData query={query}>
      {(data) => <OverviewContent data={data} />}
    </RouteData>
  );
}

function OverviewContent({ data }: { data: HubGrid }) {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const total = data.groups.reduce(
    (sum, group) => sum + group.services.length,
    0,
  );
  const chosen = resolveChoice(
    search.status,
    plainChoices(GridEnvironmentStatusSchema.options),
    "status",
  );
  const problems = problemsOf([
    chosen,
    ...unknownFilters(search, [
      { name: "q", label: "Service" },
      { name: "status", label: "Newest deployment" },
    ]),
  ]);
  const panels =
    problems.length > 0
      ? []
      : kindPanels(data.groups, data.attention, {
          ...search,
          status: chosen.id,
        });
  const shown = panels.reduce((sum, panel) => sum + panel.services.length, 0);
  return (
    <>
      <PageHeader
        title="Overview"
        description="Every active service and where it runs, as Delivery last recorded it. This is the deployment record, not live runtime health."
      />
      <div className="page-sections">
        <FigureStrip
          label="Services by standing"
          figures={overviewFigures(
            data.groups.flatMap((group) => group.services),
          )}
        />
        <AttentionPanel
          items={data.attention}
          collapseAfter={ATTENTION_COLLAPSE_AFTER}
        />
        <div className="overview-filter">
          <FilterForm
            label="Filter services"
            onSearch={(form) => {
              void navigate({
                search: PipelineSearchSchema.parse(formSearch(form)),
              });
            }}
            end={
              shown === total && problems.length === 0
                ? `${String(total)} services`
                : `${String(shown)} of ${String(total)} services`
            }
          >
            <FilterInput
              label="Service"
              type="search"
              name="q"
              defaultValue={search.q ?? ""}
            />
            <FilterSelect
              label="Newest deployment"
              name="status"
              defaultValue={search.status ?? ""}
            >
              <option value="">Any status</option>
              {GridEnvironmentStatusSchema.options.map((status) => (
                <option key={status} value={status}>
                  {statusLabel(status)}
                </option>
              ))}
            </FilterSelect>
          </FilterForm>
        </div>
        {problems.length > 0 ? (
          <FilterProblems problems={problems} clearTo="/" />
        ) : panels.length === 0 ? (
          <State kind="empty">
            {total === 0
              ? "No active service is registered with Delivery yet."
              : "No services match these filters."}
          </State>
        ) : (
          <OverviewPanels panels={panels} />
        )}
      </div>
    </>
  );
}

export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: PipelineSearchSchema,
  loader: ({ context }) => {
    void prefetchRouteQuery(context.queryClient, queries.grid());
  },
  component: OverviewPage,
});
