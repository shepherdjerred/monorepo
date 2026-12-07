import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Chip,
  DataTable,
  FigureStrip,
  HeaderBar,
  Section,
  Sparkline,
  State,
  formatCount,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  branchCommitColumn,
  pipelineLinkColumn,
  relativeTimeColumn,
  workspaceCoverageColumns,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  WindowTabs,
  coverageSeverity,
  formatPct,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  CoverageTrendPoint,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const WORKSPACE_COLUMNS = workspaceCoverageColumns({
  includeUpdated: true,
  showLineCounts: true,
});

const TREND_COLUMNS: readonly DataTableColumn<CoverageTrendPoint>[] = [
  pipelineLinkColumn((row) => row.runId),
  branchCommitColumn(),
  {
    key: "linePct",
    header: "Lines",
    align: "right",
    sortValue: (row) => row.linePct,
    render: (row) => (
      <Chip severity={coverageSeverity(row.linePct)}>
        {formatPct(row.linePct)}
      </Chip>
    ),
  },
  {
    key: "functionPct",
    header: "Functions",
    align: "right",
    sortValue: (row) => row.functionPct,
    render: (row) => (
      <span className="te-mono">{formatPct(row.functionPct)}</span>
    ),
  },
  {
    key: "branchPct",
    header: "Branches",
    align: "right",
    sortValue: (row) => row.branchPct,
    render: (row) => (
      <span className="te-mono">{formatPct(row.branchPct)}</span>
    ),
  },
  relativeTimeColumn("startedAt", "Started", (row) => row.startedAt),
];

function CoverageSummaryStrip({
  latest,
  workspaceCount,
  snapshotCount,
}: {
  readonly latest: CoverageTrendPoint | undefined;
  readonly workspaceCount: number;
  readonly snapshotCount: number;
}): React.JSX.Element {
  return (
    <FigureStrip
      label="Latest coverage summary"
      figures={[
        {
          label: "Line coverage",
          value: formatPct(latest?.linePct ?? null),
          hint:
            latest === undefined
              ? "No runs"
              : `${formatCount(latest.linesCovered)} / ${formatCount(latest.linesTotal)}`,
          severity: coverageSeverity(latest?.linePct ?? null),
        },
        {
          label: "Function coverage",
          value: formatPct(latest?.functionPct ?? null),
          hint:
            latest === undefined
              ? undefined
              : `${formatCount(latest.functionsCovered)} / ${formatCount(latest.functionsTotal)}`,
          severity: coverageSeverity(latest?.functionPct ?? null),
        },
        {
          label: "Branch coverage",
          value: formatPct(latest?.branchPct ?? null),
          hint:
            latest === undefined
              ? undefined
              : `${formatCount(latest.branchesCovered)} / ${formatCount(latest.branchesTotal)}`,
          severity: coverageSeverity(latest?.branchPct ?? null),
        },
        {
          label: "Workspaces",
          value: formatCount(workspaceCount),
          hint: `${String(snapshotCount)} snapshots`,
        },
      ]}
    />
  );
}

export function CoveragePage(): React.JSX.Element {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const search = useSearch({ from: "/coverage" });
  const windowDays: WindowDays = search.window;

  const trends = useQuery(trpc.coverage.trends.queryOptions({ windowDays }));
  const workspaces = useQuery(
    trpc.coverage.byWorkspace.queryOptions({ windowDays }),
  );

  const setWindow = (next: WindowDays): void => {
    void navigate({ to: "/coverage", search: { window: next } });
  };

  const trendPoints = trends.data ?? [];
  const latest = trendPoints.at(-1);
  const wsRows = workspaces.data ?? [];

  return (
    <>
      <HeaderBar
        title="Coverage"
        meta={`Last ${String(windowDays)} days`}
        tabs={<WindowTabs value={windowDays} onChange={setWindow} />}
      />
      <main id="main" className="te-stack">
        <CoverageSummaryStrip
          latest={latest}
          workspaceCount={wsRows.length}
          snapshotCount={trendPoints.length}
        />

        <Section title="Coverage by workspace" count={wsRows.length}>
          {workspaces.isPending ? (
            <State kind="loading">Loading workspace coverage…</State>
          ) : workspaces.isError ? (
            <State kind="error">
              Failed to load workspace coverage: {workspaces.error.message}
            </State>
          ) : wsRows.length === 0 ? (
            <State kind="empty">
              No workspace coverage recorded in the last {String(windowDays)}{" "}
              days.
            </State>
          ) : (
            <DataTable
              caption="Coverage by workspace"
              hideCaption
              rows={wsRows}
              rowKey={(row) => `${row.workspace}:${row.format}`}
              columns={WORKSPACE_COLUMNS}
              searchText={(row) => `${row.workspace} ${row.format}`}
              searchPlaceholder="Filter workspaces…"
              defaultSort={{ key: "linePct", direction: "ascending" }}
            />
          )}
        </Section>

        <Section title="Coverage history" count={trendPoints.length}>
          {trends.isPending ? (
            <State kind="loading">Loading coverage history…</State>
          ) : trends.isError ? (
            <State kind="error">
              Failed to load coverage history: {trends.error.message}
            </State>
          ) : trendPoints.length === 0 ? (
            <State kind="empty">
              No coverage runs recorded in the last {String(windowDays)} days.
            </State>
          ) : (
            <>
              <div className="te-trend-bar">
                <Sparkline
                  values={trendPoints.map((point) => point.linePct)}
                  width={280}
                  height={40}
                  severity={coverageSeverity(latest?.linePct ?? null)}
                  label="Line coverage over recent runs"
                />
                <span className="te-subtle">
                  Showing {String(trendPoints.length)} runs in ascending time
                  order
                </span>
              </div>
              <DataTable
                caption="Coverage trend history"
                hideCaption
                rows={[...trendPoints].reverse()}
                rowKey={(row) => row.runId}
                columns={TREND_COLUMNS}
              />
            </>
          )}
        </Section>
      </main>
    </>
  );
}
