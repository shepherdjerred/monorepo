import { Loaded } from "@shepherdjerred/loaded";
import { PageRead } from "./page-read.tsx";
import {
  Button,
  DataTable,
  Field,
  FilterBar,
  formatCount,
  HeaderBar,
  RelativeTime,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import type { ProjectSummary, ReleaseItem } from "#shared/contract.ts";
import { fetchProjects, fetchReleases, queryKeys } from "./api.ts";
import { ProjectLink } from "./issue-cell.tsx";

function releaseColumns(
  nowMs: number | undefined,
): readonly DataTableColumn<ReleaseItem>[] {
  return [
    {
      key: "project",
      header: "Project",
      render: (release) => <ProjectLink slug={release.projectSlug} />,
    },
    {
      key: "version",
      header: "Version",
      render: (release) => (
        <Link
          className="er-link ui-mono"
          to={`/issues?project=${encodeURIComponent(release.projectSlug)}&release=${encodeURIComponent(release.version)}&tab=all`}
        >
          {release.version}
        </Link>
      ),
    },
    {
      key: "released",
      header: "Released",
      align: "right",
      render: (release) => (
        <RelativeTime
          value={release.releasedAt}
          {...(nowMs === undefined ? {} : { now: nowMs })}
        />
      ),
    },
  ];
}

export function ReleasesView({
  releases,
  projects,
  projectFilter,
  isRefreshing = false,
  nowMs,
  onProjectFilterChange,
  onRefresh,
}: {
  readonly releases: readonly ReleaseItem[];
  readonly projects: readonly ProjectSummary[];
  readonly projectFilter: string;
  readonly isRefreshing?: boolean;
  readonly nowMs?: number | undefined;
  readonly onProjectFilterChange: (next: string) => void;
  readonly onRefresh: () => void;
}): React.JSX.Element {
  const columns = useMemo(() => releaseColumns(nowMs), [nowMs]);
  return (
    <main id="main">
      <title>Releases · Errors</title>
      <HeaderBar
        title="Releases"
        meta={`${formatCount(releases.length)} ${releases.length === 1 ? "release" : "releases"}`}
        actions={
          <Button disabled={isRefreshing} onClick={onRefresh}>
            <RefreshCwIcon aria-hidden="true" />
            Refresh
          </Button>
        }
      />
      <FilterBar
        filters={
          <Field label="Project" layout="inline">
            {(control) => (
              <select
                {...control}
                value={projectFilter}
                onChange={(event) => {
                  onProjectFilterChange(event.currentTarget.value);
                }}
              >
                <option value="">All projects</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.slug}>
                    {project.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        }
        count={{
          shown: releases.length,
          total: releases.length,
          noun: { one: "release", other: "releases" },
        }}
      />

      {releases.length === 0 ? (
        <State kind="empty">No releases recorded yet.</State>
      ) : (
        <DataTable
          caption="Releases"
          hideCaption
          rows={releases}
          rowKey={(release) => release.id}
          columns={columns}
        />
      )}
    </main>
  );
}

export function ReleasesPage(): React.JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams();
  const projectFilter = searchParams.get("project") ?? "";

  const projectsQuery = useQuery({
    queryKey: queryKeys.projects,
    queryFn: ({ signal }) => fetchProjects(signal),
  });

  const releasesQuery = useQuery({
    queryKey: queryKeys.releases(projectFilter),
    queryFn: ({ signal }) =>
      fetchReleases(
        projectFilter.length > 0 ? projectFilter : undefined,
        signal,
      ),
  });

  const handleProjectChange = (next: string): void => {
    const updated = new URLSearchParams(searchParams);
    if (next.length === 0) {
      updated.delete("project");
    } else {
      updated.set("project", next);
    }
    setSearchParams(updated);
  };

  return (
    <PageRead
      state={Loaded.fromQuery(releasesQuery)}
      title={"Releases"}
      loading="Loading releases…"
      retry={() => {
        void releasesQuery.refetch();
      }}
    >
      {(data) => (
        <ReleasesView
          releases={data.items}
          projects={Loaded.getOrElse(Loaded.fromQuery(projectsQuery), [])}
          projectFilter={projectFilter}
          isRefreshing={releasesQuery.isFetching}
          onProjectFilterChange={handleProjectChange}
          onRefresh={() => {
            void Promise.all([
              releasesQuery.refetch(),
              projectsQuery.refetch(),
            ]);
          }}
        />
      )}
    </PageRead>
  );
}
