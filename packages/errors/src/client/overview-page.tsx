import { Loaded } from "@shepherdjerred/loaded";
import { PageRead } from "./page-read.tsx";
import {
  Button,
  Chip,
  DataTable,
  FigureStrip,
  formatCount,
  HeaderBar,
  Section,
  State,
  type DataTableColumn,
  type Figure,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import { useMemo } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import type {
  IssueListItem,
  OverviewResponse,
  ProjectSummary,
} from "#shared/contract.ts";
import { issueColumns } from "./issue-cell.tsx";
import { useTRPC } from "./trpc.ts";

function AttentionIssuesSection({
  issues,
  nowMs,
}: {
  readonly issues: readonly IssueListItem[];
  readonly nowMs?: number | undefined;
}): React.JSX.Element {
  const columns = useMemo(
    () => issueColumns({ projectColumn: true, nowMs }),
    [nowMs],
  );
  return (
    <Section title="Needs attention" count={formatCount(issues.length)}>
      {issues.length === 0 ? (
        <State kind="empty">
          All clear — no unresolved or regressed issues need attention.
        </State>
      ) : (
        <DataTable
          caption="Needs attention"
          hideCaption
          rows={issues}
          rowKey={(issue) => issue.id}
          columns={columns}
        />
      )}
    </Section>
  );
}

function CountCell({
  value,
  highlightError = false,
}: {
  readonly value: number;
  readonly highlightError?: boolean;
}): React.ReactNode {
  if (value === 0) {
    return <span className="ui-zero">0</span>;
  }
  return highlightError ? (
    <Chip label="Regressed" value={value} severity="error" />
  ) : (
    formatCount(value)
  );
}

const PROJECT_COLUMNS: readonly DataTableColumn<ProjectSummary>[] = [
  {
    key: "name",
    header: "Name",
    render: (project) => (
      <>
        <RouterLink
          className="er-link ui-strong"
          href={`/projects/${encodeURIComponent(project.slug)}`}
        >
          {project.name}
        </RouterLink>{" "}
        <span className="ui-mono ui-muted">{project.slug}</span>
      </>
    ),
  },
  {
    key: "unresolved",
    header: "Unresolved",
    align: "right",
    render: (project) => <CountCell value={project.unresolvedCount} />,
  },
  {
    key: "regressed",
    header: "Regressed",
    align: "right",
    render: (project) => (
      <CountCell value={project.regressedCount} highlightError />
    ),
  },
  {
    key: "active",
    header: "Active 7d",
    align: "right",
    render: (project) => <CountCell value={project.activeIssues7d} />,
  },
  {
    key: "muted",
    header: "Muted",
    align: "right",
    render: (project) => <CountCell value={project.mutedCount} />,
  },
  {
    key: "digested",
    header: "Digested total",
    align: "right",
    render: (project) => <CountCell value={project.digestedEventCount} />,
  },
];

function ProjectsSummarySection({
  projects,
}: {
  readonly projects: readonly ProjectSummary[];
}): React.JSX.Element {
  return (
    <Section title="Projects" count={formatCount(projects.length)}>
      {projects.length === 0 ? (
        <State kind="empty">
          No projects registered yet. Create one in{" "}
          <RouterLink href="/projects">Projects &amp; DSNs</RouterLink>.
        </State>
      ) : (
        <DataTable
          caption="Projects"
          hideCaption
          rows={projects}
          rowKey={(project) => String(project.id)}
          columns={PROJECT_COLUMNS}
        />
      )}
    </Section>
  );
}

export function OverviewView({
  overview,
  isRefreshing = false,
  onRefresh,
  nowMs,
}: {
  readonly overview: OverviewResponse;
  readonly isRefreshing?: boolean;
  readonly onRefresh: () => void;
  readonly nowMs?: number | undefined;
}): React.JSX.Element {
  const viewerMeta =
    overview.viewer.displayName ??
    overview.viewer.login ??
    `${formatCount(overview.totalStoredEvents)} stored events`;

  const figures: readonly Figure[] = [
    {
      label: "Unresolved",
      value: formatCount(overview.totalUnresolved),
      severity: overview.totalUnresolved > 0 ? "warning" : "ok",
    },
    {
      label: "Regressed",
      value: formatCount(overview.totalRegressed),
      severity: overview.totalRegressed > 0 ? "error" : "ok",
    },
    {
      label: "Active (7d)",
      value: formatCount(overview.activeIssues7d),
      hint: `${formatCount(overview.projects.length)} projects`,
    },
    {
      label: "Events (24h)",
      value: formatCount(overview.events24h),
      hint: `${formatCount(overview.totalDigestedEvents)} total`,
    },
  ];

  return (
    <main id="main">
      <title>Errors</title>
      <HeaderBar
        titleId="main-heading"
        title="Errors"
        meta={viewerMeta}
        actions={
          <Button disabled={isRefreshing} onClick={onRefresh}>
            <RefreshCwIcon aria-hidden="true" />
            Refresh
          </Button>
        }
      />
      <FigureStrip figures={figures} />
      <AttentionIssuesSection issues={overview.attentionIssues} nowMs={nowMs} />
      <ProjectsSummarySection projects={overview.projects} />
    </main>
  );
}

export function OverviewPage(): React.JSX.Element {
  const trpc = useTRPC();
  const overviewQuery = useQuery(trpc.overview.get.queryOptions());

  return (
    <PageRead
      state={Loaded.fromQuery(overviewQuery)}
      title={"Errors"}
      loading="Loading error overview…"
      retry={() => {
        void overviewQuery.refetch();
      }}
    >
      {(data) => (
        <OverviewView
          overview={data}
          isRefreshing={overviewQuery.isFetching}
          onRefresh={() => {
            void overviewQuery.refetch();
          }}
        />
      )}
    </PageRead>
  );
}
