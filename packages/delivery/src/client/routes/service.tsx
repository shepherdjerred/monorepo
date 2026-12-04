import {
  Link,
  Outlet,
  createRoute,
  useMatchRoute,
  useRouter,
} from "@tanstack/react-router";
import { NavTabs, Section, State } from "@shepherdjerred/console-ui";
import { RouterPager } from "#client/components/pager.tsx";
import { useQuery } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { RouteData } from "#client/routes/route-data.tsx";
import type { hub } from "#client/api.ts";
import { prefetchRouteQuery, queries } from "#client/queries.ts";
import { PageHeader } from "#client/components/page-header.tsx";
import { Status } from "#client/components/status.tsx";
import { RelativeTime } from "@shepherdjerred/console-ui";
import { ShortSha, ToolLinks } from "#client/components/links.tsx";
import { PipelineGraph } from "#client/components/pipeline/pipeline-graph.tsx";
import { pipelineStages } from "#client/components/pipeline/pipeline-view-model.ts";
import { CursorSearchSchema } from "./search-schemas.ts";
import { Route as rootRoute } from "./root.tsx";
import { revisionLabel } from "#client/components/identifier.tsx";

type ServicePipeline = Awaited<ReturnType<typeof hub.pipeline>>;
const ServicePipelineContext = createContext<ServicePipeline | null>(null);

function ServiceTabs({ serviceId }: { readonly serviceId: string }) {
  const matchRoute = useMatchRoute();
  const params = { serviceId };
  const promotionHref = `/pipelines/${encodeURIComponent(serviceId)}`;
  const executionsHref = `${promotionHref}/executions`;
  return (
    <NavTabs
      label="Service views"
      items={[
        {
          href: promotionHref,
          label: "Promotion",
          current:
            matchRoute({
              to: "/pipelines/$serviceId",
              params,
              fuzzy: false,
            }) !== false,
        },
        {
          href: executionsHref,
          label: "Executions",
          current:
            matchRoute({
              to: "/pipelines/$serviceId/executions",
              params,
              fuzzy: true,
            }) !== false,
        },
      ]}
      renderLink={({ href, className, "aria-current": current, children }) =>
        href === executionsHref ? (
          <Link
            to="/pipelines/$serviceId/executions"
            params={params}
            className={className}
            aria-current={current}
          >
            {children}
          </Link>
        ) : (
          <Link
            to="/pipelines/$serviceId"
            params={params}
            className={className}
            aria-current={current}
          >
            {children}
          </Link>
        )
      }
    />
  );
}

function ServiceLayout() {
  const { serviceId } = serviceRoute.useParams();
  const query = useQuery(queries.pipeline(serviceId));
  return (
    <RouteData query={query}>
      {(data) => <ServiceContent data={data} />}
    </RouteData>
  );
}

function ServiceContent({ data }: { data: ServicePipeline }) {
  const { serviceId } = serviceRoute.useParams();
  return (
    <>
      <PageHeader
        lead={<Link to="/pipelines">Pipelines</Link>}
        title={data.service.title}
        description={`Promotion for ${data.service.id}: source to runtime.`}
        tabs={<ServiceTabs serviceId={serviceId} />}
        actions={<ToolLinks links={data.service.links} />}
      />
      <ServicePipelineContext value={data}>
        <Outlet />
      </ServicePipelineContext>
    </>
  );
}

const serviceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/pipelines/$serviceId",
  loader: ({ context, params }) => {
    void prefetchRouteQuery(
      context.queryClient,
      queries.pipeline(params.serviceId),
    );
  },
  component: ServiceLayout,
});

function useServicePipeline() {
  const data = useContext(ServicePipelineContext);
  if (data === null) throw new Error("Service route is missing its pipeline");
  return data;
}

function PipelinePage() {
  const data = useServicePipeline();
  const buildId = data.latestBuild?.id;
  const ci = useQuery({
    ...queries.ci(buildId ?? ""),
    enabled: buildId !== undefined,
  });
  const stages = pipelineStages(data.stages, ci.data);
  return (
    <section aria-labelledby="pipeline-heading">
      <h2 id="pipeline-heading" className="visually-hidden">
        Promotion
      </h2>
      <p className="muted">
        Each stage shows the newest run that reached it. Stages can show
        different revisions while a change moves through.
      </p>
      <PipelineGraph
        label={`${data.service.title} promotion`}
        stages={stages}
      />
    </section>
  );
}

const pipelineRoute = createRoute({
  getParentRoute: () => serviceRoute,
  path: "/",
  component: PipelinePage,
});

function ExecutionsPage() {
  const { serviceId } = serviceRoute.useParams();
  const { cursor } = executionsRoute.useSearch();
  const query = useQuery(queries.executions(serviceId, cursor));
  return (
    <RouteData query={query}>
      {(data) => <ExecutionsContent data={data} />}
    </RouteData>
  );
}

function ExecutionsContent({
  data,
}: {
  data: Awaited<ReturnType<typeof hub.executions>>;
}) {
  const { serviceId } = serviceRoute.useParams();
  const { cursor } = executionsRoute.useSearch();
  const router = useRouter();
  const hrefFor = (next: string | undefined) =>
    router.buildLocation({
      to: "/pipelines/$serviceId/executions",
      params: { serviceId },
      search: next === undefined ? {} : { cursor: next },
    }).href;
  return (
    <div className="page-sections">
      <Section title="Executions">
        {data.items.length === 0 ? (
          <State kind="empty">No builds or composed version sets yet.</State>
        ) : (
          <div className="ui-table-scroll">
            <table className="ui-table" data-stack>
              <thead>
                <tr>
                  <th scope="col">Change</th>
                  <th scope="col">Status</th>
                  <th scope="col">Version set</th>
                  <th scope="col">Environments</th>
                  <th scope="col">Started</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((execution) => (
                  <tr key={execution.id}>
                    <th scope="row" data-label="Change" data-wrap>
                      {execution.build === null ? (
                        execution.versionSet === null ? (
                          execution.id
                        ) : (
                          <Link
                            to="/versions/$versionSetId"
                            params={{ versionSetId: execution.versionSet.id }}
                          >
                            Composed{" "}
                            {revisionLabel(execution.versionSet.revision)}
                          </Link>
                        )
                      ) : (
                        <Link
                          to="/builds/$"
                          params={{ _splat: execution.build.id }}
                        >
                          <ShortSha sha={execution.build.sourceRevision} />
                          {execution.build.pipelineNumber !== null &&
                            ` · #${String(execution.build.pipelineNumber)}`}
                        </Link>
                      )}
                    </th>
                    <td data-label="Status">
                      <Status value={execution.status} />
                    </td>
                    <td data-label="Version set">
                      {execution.versionSet === null
                        ? "—"
                        : revisionLabel(execution.versionSet.revision)}
                    </td>
                    <td data-label="Environments" data-wrap>
                      <ul className="inline-list">
                        {execution.deployments.map((deployment) => (
                          <li key={deployment.deploymentId}>
                            <Link
                              to="/deployments/$deploymentId"
                              params={{ deploymentId: deployment.deploymentId }}
                            >
                              <Status value={deployment.status} />{" "}
                              {deployment.environmentId}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td data-label="Started">
                      <RelativeTime value={execution.createdAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <RouterPager
          newerHref={cursor === undefined ? undefined : hrefFor(undefined)}
          olderHref={
            data.nextCursor === null ? undefined : hrefFor(data.nextCursor)
          }
        />
      </Section>
    </div>
  );
}

const executionsRoute = createRoute({
  getParentRoute: () => serviceRoute,
  path: "/executions",
  validateSearch: CursorSearchSchema,
  loaderDeps: ({ search }) => ({ cursor: search.cursor }),
  loader: ({ context, params, deps }) => {
    void prefetchRouteQuery(
      context.queryClient,
      queries.executions(params.serviceId, deps.cursor),
    );
  },
  component: ExecutionsPage,
});

export const serviceTree = serviceRoute.addChildren([
  pipelineRoute,
  executionsRoute,
]);
