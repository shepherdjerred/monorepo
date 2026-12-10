import { Loaded } from "@shepherdjerred/loaded";
import { PageRead } from "./page-read.tsx";
import {
  Button,
  DataTable,
  FilterBar,
  formatCount,
  HeaderBar,
  RelativeTime,
  Select,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import { useMemo } from "react";
import type { ProjectSummary, ReleaseItem } from "#shared/contract.ts";
import { ProjectLink } from "./issue-cell.tsx";
import { RouterLink } from "@shepherdjerred/console-client";
import { useTRPC } from "./trpc.ts";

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
        <RouterLink
          className="er-link ui-mono"
          href={`/issues?project=${encodeURIComponent(release.projectSlug)}&release=${encodeURIComponent(release.version)}&tab=all`}
        >
          {release.version}
        </RouterLink>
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
        titleId="main-heading"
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
          <Select
            label="Project"
            value={projectFilter}
            onValueChange={onProjectFilterChange}
            options={[
              { value: "", label: "All projects" },
              ...projects.map((project) => ({
                value: project.slug,
                label: project.name,
              })),
            ]}
          />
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

/** `/releases`; `?project=` narrows the list to one project. */
export function ReleasesPage({
  projectFilter,
  onProjectFilterChange,
}: {
  readonly projectFilter: string;
  readonly onProjectFilterChange: (next: string) => void;
}): React.JSX.Element {
  const trpc = useTRPC();
  const projectsQuery = useQuery(trpc.projects.list.queryOptions());
  const releasesQuery = useQuery(
    trpc.releases.list.queryOptions(
      projectFilter.length > 0 ? { project: projectFilter } : {},
    ),
  );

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
          projects={
            Loaded.getOrElse(Loaded.fromQuery(projectsQuery), undefined)
              ?.items ?? []
          }
          projectFilter={projectFilter}
          isRefreshing={releasesQuery.isFetching}
          onProjectFilterChange={onProjectFilterChange}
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
