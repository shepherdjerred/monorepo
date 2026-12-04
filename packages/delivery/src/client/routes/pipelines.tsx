import { Link, createRoute, useNavigate } from "@tanstack/react-router";
import { Button, Section, State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { RouteData } from "#client/routes/route-data.tsx";
import {
  PipelineStatusSchema,
  type BuildView,
  type HubService,
  type HubOverview,
  type PipelineStatus,
} from "#shared/hub/hub-contract.ts";
import { prefetchRouteQuery, queries } from "#client/queries.ts";
import {
  ATTENTION_COLLAPSE_AFTER,
  AttentionPanel,
} from "#client/components/attention-panel.tsx";
import { PageHeader } from "#client/components/page-header.tsx";
import { Status, statusLabel } from "#client/components/status.tsx";
import { RelativeTime } from "@shepherdjerred/console-ui";
import { ShortSha, ToolLinks } from "#client/components/links.tsx";
import {
  ciStatus,
  filterPipelines,
  lastDeployment,
} from "./pipeline-list-model.ts";
import {
  plainChoices,
  problemsOf,
  resolveChoice,
  unknownFilters,
} from "./catalog-filter.ts";
import { FilterInput, FilterProblems, FilterSelect } from "./list-page.tsx";
import { PipelineSearchSchema, formSearch } from "./search-schemas.ts";
import { Route as rootRoute } from "./root.tsx";

/**
 * The service's newest CI run: its own result and its Woodpecker pipeline
 * number, which every service built by that run shares. It says nothing
 * about the environments; the stages column does.
 */
function CiRunCell({ build }: { build: BuildView | null }) {
  if (build === null) return <span className="muted">No CI run</span>;
  return (
    <span className="execution-cell">
      <Status value={ciStatus(build)} />
      <Link to="/builds/$" params={{ _splat: build.id }}>
        {build.pipelineNumber === null
          ? "View build"
          : `CI run #${String(build.pipelineNumber)}`}
      </Link>
    </span>
  );
}

function SourceCell({ build }: { build: BuildView | null }) {
  if (build === null) return <span className="muted">—</span>;
  const commit = build.links.find((link) => link.kind === "github");
  return commit === undefined ? (
    <ShortSha sha={build.sourceRevision} />
  ) : (
    <a href={commit.url}>
      <ShortSha sha={build.sourceRevision} />
      <span aria-hidden="true"> ↗</span>
    </a>
  );
}

/** Stage states a glyph says alone; every other one is spelled out. */
const SETTLED: ReadonlySet<PipelineStatus> = new Set([
  "succeeded",
  "not_started",
]);

/**
 * Each stage's current state: the newest CI run's build, then each
 * environment's newest deployment, where a failure that locked the
 * environment reads "recovery required".
 */
function StageStrip({ pipeline }: { pipeline: HubService }) {
  const build = pipeline.latestBuild;
  return (
    <ol className="environment-strip" aria-label={`${pipeline.title} stages`}>
      {build !== null && (
        <li>
          <Link
            to="/builds/$"
            params={{ _splat: build.id }}
            className="ui-chip"
            data-kind="tag"
          >
            <Status value={ciStatus(build)} hideLabel />
            <span className="env-name">Build</span>
          </Link>
        </li>
      )}
      {pipeline.environments.map((env) => (
        <li key={env.id}>
          <Link
            to="/environments/$"
            params={{ _splat: env.id }}
            className="ui-chip"
            data-kind="tag"
          >
            {env.recoveryRequired ? (
              <Status value="failed" label="recovery required" />
            ) : (
              <Status value={env.status} hideLabel={SETTLED.has(env.status)} />
            )}
            <span className="env-name">{env.name}</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

/**
 * When the pipeline last built and last deployed, each named: a build and a
 * deployment are different events, and a deployment of an older build is
 * still the newest thing that happened to the pipeline.
 */
function LastActivity({ pipeline }: { pipeline: HubService }) {
  const deployed = lastDeployment(pipeline);
  const build = pipeline.latestBuild;
  return (
    <span className="last-activity">
      <span>
        Last build{" "}
        {build === null ? (
          <span className="muted">never</span>
        ) : (
          <RelativeTime value={build.createdAt} />
        )}
      </span>
      <span>
        Last deployment{" "}
        {deployed === null ? (
          <span className="muted">never</span>
        ) : (
          <RelativeTime value={deployed} />
        )}
      </span>
    </span>
  );
}

function PipelineRow({ pipeline }: { pipeline: HubService }) {
  return (
    <tr>
      <th scope="row" data-label="Name" data-wrap>
        <Link
          to="/pipelines/$serviceId"
          params={{ serviceId: pipeline.id }}
          className="pipeline-name"
        >
          {pipeline.title}
        </Link>
        <small className="muted">{pipeline.id}</small>
      </th>
      <td data-label="Latest CI run" data-wrap>
        <CiRunCell build={pipeline.latestBuild} />
      </td>
      <td data-label="Source revision" data-wrap>
        <SourceCell build={pipeline.latestBuild} />
      </td>
      <td data-label="Stages" data-wrap>
        <StageStrip pipeline={pipeline} />
      </td>
      <td data-label="Last activity" data-wrap>
        <LastActivity pipeline={pipeline} />
      </td>
    </tr>
  );
}

function PipelinesPage() {
  const query = useQuery(queries.hub());
  return (
    <RouteData query={query}>
      {(data) => <PipelinesContent data={data} />}
    </RouteData>
  );
}

function PipelinesContent({ data }: { data: HubOverview }) {
  const search = pipelinesRoute.useSearch();
  const navigate = useNavigate({ from: pipelinesRoute.fullPath });
  const chosen = resolveChoice(
    search.status,
    plainChoices(PipelineStatusSchema.options),
    "status",
  );
  const problems = problemsOf([
    chosen,
    ...unknownFilters(search, [
      { name: "q", label: "Name" },
      { name: "status", label: "Stage status" },
    ]),
  ]);
  const pipelines =
    problems.length > 0
      ? []
      : filterPipelines(data.services, { ...search, status: chosen.id });
  return (
    <>
      <PageHeader
        title="Pipelines"
        description="Every pipeline from commit to runtime: its newest CI run, and where each environment stands."
        actions={<ToolLinks links={data.tools} />}
      />
      {/* What needs someone leads, as on the overview. */}
      <AttentionPanel
        items={data.attention}
        collapseAfter={ATTENTION_COLLAPSE_AFTER}
      />
      <div className="page-sections">
        <Section
          title="Pipelines"
          count={`${String(pipelines.length)}${
            pipelines.length === data.services.length
              ? ""
              : ` of ${String(data.services.length)}`
          }`}
        >
          <form
            className="ui-toolbar"
            role="search"
            aria-label="Filter pipelines"
            data-search-form
            onSubmit={(event) => {
              event.preventDefault();
              void navigate({
                search: PipelineSearchSchema.parse(
                  formSearch(event.currentTarget),
                ),
              });
            }}
          >
            <FilterInput
              label="Name"
              type="search"
              name="q"
              defaultValue={search.q ?? ""}
            />
            <FilterSelect
              label="Stage status"
              name="status"
              defaultValue={search.status ?? ""}
            >
              <option value="">Any status</option>
              {PipelineStatusSchema.options.map((status) => (
                <option key={status} value={status}>
                  {statusLabel(status)}
                </option>
              ))}
            </FilterSelect>
            <Button type="submit">Filter</Button>
          </form>
          {problems.length > 0 ? (
            <FilterProblems problems={problems} clearTo="/pipelines" />
          ) : pipelines.length === 0 ? (
            <State kind="empty">
              {data.services.length === 0
                ? "No services publish through Delivery yet."
                : "No pipelines match these filters."}
            </State>
          ) : (
            <div className="ui-table-scroll">
              <table className="ui-table" data-stack>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Latest CI run</th>
                    <th scope="col">Source revision</th>
                    <th scope="col">Stages</th>
                    <th scope="col">Last activity</th>
                  </tr>
                </thead>
                <tbody>
                  {pipelines.map((pipeline) => (
                    <PipelineRow key={pipeline.id} pipeline={pipeline} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
      </div>
    </>
  );
}

const pipelinesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pipelines",
  validateSearch: PipelineSearchSchema,
  loader: ({ context }) => {
    void prefetchRouteQuery(context.queryClient, queries.hub());
  },
  component: PipelinesPage,
});

export const pipelineListRoutes = [pipelinesRoute];
