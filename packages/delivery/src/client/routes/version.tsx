import { Link, createRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { RouteData } from "#client/routes/route-data.tsx";
import type { ExecutionTrace } from "#shared/hub/hub-contract.ts";
import { delivery } from "#client/api.ts";
import { prefetchRouteQuery, queries } from "#client/queries.ts";
import { ErrorNotice } from "#client/components/notices.tsx";
import { TracePage } from "./trace-page.tsx";
import { VersionSearchSchema, formSearch } from "./search-schemas.ts";
import { Route as rootRoute } from "./root.tsx";
import { revisionLabel } from "#client/components/identifier.tsx";
import { Button, Field, Section, State } from "@shepherdjerred/console-ui";

function Comparison({ from, to }: { from: string; to: string }) {
  const diff = useQuery({
    queryKey: ["diff", from, to],
    queryFn: () => delivery.diff(from, to),
  });
  if (diff.isPending) return <State kind="loading">Comparing…</State>;
  if (diff.error !== null) return <ErrorNotice error={diff.error} />;
  if (diff.data.length === 0)
    return <State kind="empty">No artifact changes.</State>;
  return (
    <ul className="diff">
      {diff.data.map((change) => (
        <li key={change.component}>
          <strong>{change.component}</strong>{" "}
          <span className="mono">
            {change.before?.version ?? "Absent"}{" "}
            <span aria-hidden="true">→</span>
            <span className="ui-sr-only"> to </span>{" "}
            {change.after?.version ?? "Removed"}
          </span>
        </li>
      ))}
    </ul>
  );
}

function VersionPage() {
  const { versionSetId } = Route.useParams();
  const query = useQuery(queries.versionTrace(versionSetId));
  return (
    <RouteData query={query}>
      {(data) => <VersionContent data={data} />}
    </RouteData>
  );
}

function VersionContent({ data }: { data: ExecutionTrace }) {
  const { versionSetId } = Route.useParams();
  const { compare } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const versions = useQuery(queries.versions(data.service.id));
  const revision = data.versionSet?.revision ?? 0;
  return (
    <>
      <TracePage
        trace={data}
        title={`Version set ${revisionLabel(revision)}`}
      />
      <Section title="Compare">
        <form
          className="ui-toolbar"
          onSubmit={(event) => {
            event.preventDefault();
            void navigate({
              search: VersionSearchSchema.parse(
                formSearch(event.currentTarget),
              ),
            });
          }}
        >
          <Field label="Against version set" layout="inline">
            {(control) => (
              <select
                {...control}
                name="compare"
                defaultValue={compare ?? ""}
                required
              >
                <option value="">Choose a revision</option>
                {versions.data
                  ?.filter((version) => version.id !== versionSetId)
                  .map((version) => (
                    <option key={version.id} value={version.id}>
                      {revisionLabel(version.revision)}
                    </option>
                  ))}
              </select>
            )}
          </Field>
          <Button type="submit">Compare</Button>
          {compare !== undefined && (
            <Link to="/versions/$versionSetId" params={{ versionSetId }}>
              Clear
            </Link>
          )}
        </form>
        {compare !== undefined && (
          <Comparison from={compare} to={versionSetId} />
        )}
      </Section>
    </>
  );
}

export const Route = createRoute({
  getParentRoute: () => rootRoute,
  path: "/versions/$versionSetId",
  validateSearch: VersionSearchSchema,
  loader: ({ context, params }) => {
    void prefetchRouteQuery(
      context.queryClient,
      queries.versionTrace(params.versionSetId),
    );
  },
  component: VersionPage,
});
