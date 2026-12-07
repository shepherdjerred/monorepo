import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  DataTable,
  FigureStrip,
  HeaderBar,
  Section,
  Sparkline,
  State,
  formatCount,
  type DataTableColumn,
  type Severity,
} from "@shepherdjerred/console-ui";
import {
  branchCommitColumn,
  durationColumn,
  flakyBaseColumns,
  pipelineLinkColumn,
  relativeTimeColumn,
  statusColumn,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  WindowTabs,
  coverageSeverity,
  formatMs,
  formatPct,
  shortSha,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  CoverageTrendPoint,
  FlakyTestRow,
  OverviewSummary,
  RunSummaryRow,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const FLAKY_COLUMNS = flakyBaseColumns("Flakes / Runs");

const RECENT_RUN_COLUMNS: readonly DataTableColumn<RunSummaryRow>[] = [
  pipelineLinkColumn((row) => row.id),
  statusColumn(),
  branchCommitColumn(),
  {
    key: "cases",
    header: "Cases",
    align: "right",
    sortValue: (row) => row.totalCases,
    render: (row) => (
      <span className="te-mono">
        {row.passedCases}/{row.totalCases}
        {row.flakyCases > 0 ? ` (${String(row.flakyCases)} flaky)` : ""}
      </span>
    ),
  },
  durationColumn(),
  relativeTimeColumn("started", "Started", (row) => row.startedAt),
];

function passRateSeverity(rate: number | null): Severity {
  if (rate === null) return "unknown";
  if (rate >= 95) return "ok";
  if (rate >= 80) return "warning";
  return "error";
}

function OverviewSummaryStrip({
  data,
  latestTrend,
}: {
  readonly data: OverviewSummary;
  readonly latestTrend: CoverageTrendPoint | undefined;
}): React.JSX.Element {
  return (
    <FigureStrip
      label="Test engine summary"
      figures={[
        {
          label: "Run pass rate",
          value: formatPct(data.runPassRate),
          hint: `${formatCount(data.passedRuns)} of ${formatCount(data.totalRuns)} runs`,
          severity: passRateSeverity(data.runPassRate),
          href: "/runs",
        },
        {
          label: "Flaky tests",
          value: formatCount(data.flakyTestCount),
          hint: `${formatCount(data.totalExecutions)} executions`,
          severity: data.flakyTestCount === 0 ? "ok" : "warning",
          href: "/flakes",
        },
        {
          label: "Avg run duration",
          value: formatMs(data.avgRunDurationMs),
          hint: `${String(data.workspaces.length)} workspaces`,
          href: "/slow",
        },
        {
          label: "Line coverage",
          value: formatPct(data.latestLineCoveragePct),
          hint:
            latestTrend === undefined
              ? "No coverage runs"
              : `Pipeline #${String(latestTrend.pipelineNumber)}`,
          severity: coverageSeverity(data.latestLineCoveragePct),
          href: "/coverage",
        },
      ]}
      renderLink={(linkProps) => (
        <Link to={linkProps.href} className={linkProps.className}>
          {linkProps.children}
        </Link>
      )}
    />
  );
}

function CoverageTrendBody({
  trends,
  windowDays,
}: {
  readonly trends: readonly CoverageTrendPoint[];
  readonly windowDays: WindowDays;
}): React.JSX.Element {
  const latest = trends.at(-1);
  if (latest === undefined || trends.length === 0) {
    return (
      <State kind="empty">
        No coverage snapshots recorded in the last {String(windowDays)} days.
      </State>
    );
  }
  return (
    <div className="te-trend-bar">
      <div className="te-inline">
        <Sparkline
          values={trends.map((point) => point.linePct)}
          width={220}
          height={36}
          severity={coverageSeverity(latest.linePct)}
          label={`Line coverage trend over ${String(trends.length)} runs`}
        />
        <div className="te-case-cell">
          <span className="te-case-name">
            Latest: {formatPct(latest.linePct)} lines
          </span>
          <span className="te-subtle">
            Functions {formatPct(latest.functionPct)} · Branches{" "}
            {formatPct(latest.branchPct)}
          </span>
        </div>
      </div>
      <span className="te-subtle te-mono">
        #{latest.pipelineNumber} · {latest.branch} ·{" "}
        {shortSha(latest.commitSha)}
      </span>
    </div>
  );
}

function FlakyPreviewBody({
  isPending,
  errorMessage,
  rows,
  windowDays,
}: {
  readonly isPending: boolean;
  readonly errorMessage: string | undefined;
  readonly rows: readonly FlakyTestRow[] | undefined;
  readonly windowDays: WindowDays;
}): React.JSX.Element {
  if (isPending) {
    return <State kind="loading">Loading flaky tests…</State>;
  }
  if (errorMessage !== undefined) {
    return (
      <State kind="error">Failed to load flaky tests: {errorMessage}</State>
    );
  }
  if (rows === undefined || rows.length === 0) {
    return (
      <State kind="empty">
        No flaky tests detected in the last {String(windowDays)} days.
      </State>
    );
  }
  return (
    <DataTable
      caption="Top flaky tests"
      hideCaption
      rows={rows}
      rowKey={(row) => row.testCaseId}
      columns={FLAKY_COLUMNS}
      defaultSort={{ key: "flakeRate", direction: "descending" }}
    />
  );
}

function RecentRunsPreviewBody({
  isPending,
  errorMessage,
  rows,
}: {
  readonly isPending: boolean;
  readonly errorMessage: string | undefined;
  readonly rows: readonly RunSummaryRow[] | undefined;
}): React.JSX.Element {
  if (isPending) {
    return <State kind="loading">Loading recent runs…</State>;
  }
  if (errorMessage !== undefined) {
    return <State kind="error">Failed to load runs: {errorMessage}</State>;
  }
  if (rows === undefined || rows.length === 0) {
    return (
      <State kind="empty">
        No test runs have been ingested yet. POST to{" "}
        <span className="te-mono">/api/ingest/run</span> to begin.
      </State>
    );
  }
  return (
    <DataTable
      caption="Recent test runs"
      hideCaption
      rows={rows}
      rowKey={(row) => row.id}
      columns={RECENT_RUN_COLUMNS}
    />
  );
}

export function OverviewPage(): React.JSX.Element {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const search = useSearch({ from: "/" });
  const windowDays: WindowDays = search.window;

  const summary = useQuery(trpc.overview.summary.queryOptions({ windowDays }));
  const flakes = useQuery(
    trpc.flakes.list.queryOptions({ windowDays, limit: 8 }),
  );
  const trends = useQuery(trpc.coverage.trends.queryOptions({ windowDays }));
  const runs = useQuery(trpc.runs.list.queryOptions({ limit: 8 }));

  const setWindow = (next: WindowDays): void => {
    void navigate({ to: "/", search: { window: next } });
  };

  return (
    <>
      <HeaderBar
        title="Test Engine"
        meta={`Last ${String(windowDays)} days`}
        tabs={<WindowTabs value={windowDays} onChange={setWindow} />}
      />
      <main id="main" className="te-stack">
        {summary.isPending ? (
          <State kind="loading">Loading test analytics overview…</State>
        ) : summary.isError ? (
          <State kind="error">
            Failed to load overview: {summary.error.message}
          </State>
        ) : (
          <OverviewSummaryStrip
            data={summary.data}
            latestTrend={trends.data?.at(-1)}
          />
        )}

        <Section
          title="Coverage trend"
          count={trends.data?.length}
          actions={
            <Link
              to="/coverage"
              search={{ window: windowDays }}
              className="te-link"
            >
              View coverage
            </Link>
          }
        >
          {trends.isPending ? (
            <State kind="loading">Loading coverage trend…</State>
          ) : trends.isError ? (
            <State kind="error">
              Failed to load coverage trend: {trends.error.message}
            </State>
          ) : (
            <CoverageTrendBody trends={trends.data} windowDays={windowDays} />
          )}
        </Section>

        <Section
          title="Top flaky tests"
          count={flakes.data?.length}
          actions={
            <Link
              to="/flakes"
              search={{ window: windowDays }}
              className="te-link"
            >
              All flakes
            </Link>
          }
        >
          <FlakyPreviewBody
            isPending={flakes.isPending}
            errorMessage={flakes.isError ? flakes.error.message : undefined}
            rows={flakes.data}
            windowDays={windowDays}
          />
        </Section>

        <Section
          title="Recent runs"
          count={runs.data?.length}
          actions={
            <Link to="/runs" search={{}} className="te-link">
              All runs
            </Link>
          }
        >
          <RecentRunsPreviewBody
            isPending={runs.isPending}
            errorMessage={runs.isError ? runs.error.message : undefined}
            rows={runs.data}
          />
        </Section>
      </main>
    </>
  );
}
