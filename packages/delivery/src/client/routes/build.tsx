import { createRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { RouteData } from "#client/routes/route-data.tsx";
import { prefetchRouteQuery, queries } from "#client/queries.ts";
import { TracePage } from "./trace-page.tsx";
import { Route as rootRoute } from "./root.tsx";

function BuildPage() {
  const { _splat: buildId = "" } = Route.useParams();
  const query = useQuery(queries.buildTrace(buildId));
  return (
    <RouteData query={query}>
      {(trace) => {
        const sha = trace.build?.sourceRevision.slice(0, 7) ?? buildId;
        return <TracePage trace={trace} title={`Change ${sha}`} />;
      }}
    </RouteData>
  );
}

export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: "/builds/$",
  loader: ({ context, params }) => {
    void prefetchRouteQuery(
      context.queryClient,
      queries.buildTrace(params._splat ?? ""),
    );
  },
  component: BuildPage,
});
