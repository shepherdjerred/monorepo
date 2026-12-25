import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  Chip,
  DataTable,
  HeaderBar,
  Meter,
  RelativeTime,
  Section,
  Sparkline,
  State,
  StatusGlyph,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  branchCommitColumn,
  durationColumn,
  flakyBaseColumns,
  pipelineLinkColumn,
  relativeTimeColumn,
  statusColumn,
  testClassColumn,
  triggerColumn,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import {
  CANCELLABLE,
  useTRPC,
} from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  COVERAGE_SCOPE_LABELS,
  EVAL_CADENCE_LABELS,
  WindowTabs,
  coverageSeverity,
  evalStatusSeverity,
  formatDeltaPct,
  formatEvalMetric,
  formatPct,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import {
  QueryPanel,
  type QueryState,
} from "@shepherdjerred/test-engine/client/query-state.tsx";
import type {
  EvalSuiteSummary,
  FlakyTestRow,
  OverviewSummary,
  RunSummaryRow,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import { OverviewSummaryStrip } from "./overview-summary-strip.tsx";
import { ReadinessMatrixSection } from "./readiness-matrix-section.tsx";

const FLAKY_COLUMNS = flakyBaseColumns("Flakes / Runs");

const RECENT_RUN_COLUMNS: readonly DataTableColumn<RunSummaryRow>[] = [
  pipelineLinkColumn((row) => row.id),
  testClassColumn(),
  triggerColumn(),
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

function CoverageScopesPreview({
  query,
  windowDays,
}: {
  readonly query: QueryState<OverviewSummary>;
  readonly windowDays: WindowDays;
}): React.JSX.Element {
  return (
    <Section
      title="Nightly coverage (3 scopes)"
      actions={
        <Link
          to="/coverage"
          search={{ window: windowDays, scope: "compare" }}
          className="te-link"
        >
          Compare all 3
        </Link>
      }
    >
      <QueryPanel query={query} noun="coverage">
        {({ coverageByScope }) => (
          <div className="te-scope-grid">
            {coverageByScope.map((item) => {
              const delta = formatDeltaPct(item.deltaLinePct);
              return (
                <Link
                  key={item.scope}
                  to="/coverage"
                  search={{ window: windowDays, scope: item.scope }}
                  className="te-scope-tile"
                >
                  <div className="te-scope-head">
                    <span className="te-scope-title">
                      {COVERAGE_SCOPE_LABELS[item.scope]}
                    </span>
                    <span className="te-subtle">
                      {String(item.workspaceCount)} ws
                    </span>
                  </div>
                  <span className="te-scope-value">
                    {formatPct(item.latestLinePct)}
                  </span>
                  {item.latestLinePct === null ? (
                    <span className="te-subtle">No nightly snapshot yet</span>
                  ) : (
                    <Meter
                      value={item.latestLinePct}
                      max={100}
                      severity={coverageSeverity(item.latestLinePct)}
                      label={`${COVERAGE_SCOPE_LABELS[item.scope]} line coverage`}
                      text={delta ?? `${formatPct(item.latestLinePct)} lines`}
                    />
                  )}
                </Link>
              );
            })}
          </div>
        )}
      </QueryPanel>
    </Section>
  );
}

function EvalsPreviewBody({
  suites,
}: {
  readonly suites: readonly EvalSuiteSummary[];
}): React.JSX.Element {
  if (suites.length === 0) {
    return (
      <State kind="empty">
        No eval runs ingested yet. Scheduled weekly and opt-in manual evals
        report to <span className="te-mono">/api/ingest/eval</span>.
      </State>
    );
  }
  return (
    <div className="te-eval-list">
      {suites.slice(0, 5).map((suite) => (
        <div key={suite.suite} className="te-eval-row">
          <div className="te-inline-wrap">
            <StatusGlyph
              severity={evalStatusSeverity(suite.latestStatus)}
              label={<span className="te-case-name">{suite.suite}</span>}
            />
            <Chip severity={suite.cadence === "scheduled" ? "info" : "unknown"}>
              {EVAL_CADENCE_LABELS[suite.cadence]}
            </Chip>
            {suite.stale ? <Chip severity="warning">Stale</Chip> : null}
          </div>
          <div className="te-inline">
            {suite.trend.length >= 2 ? (
              <Sparkline
                values={suite.trend.map((point) => point.value)}
                width={64}
                height={20}
                severity={evalStatusSeverity(suite.latestStatus)}
                label={`${suite.suite} trend`}
              />
            ) : null}
            <span className="te-mono">
              {formatEvalMetric(
                suite.primaryMetricValue,
                suite.primaryMetricUnit,
              )}
            </span>
            <span className="te-subtle">
              <RelativeTime value={suite.latestStartedAt} />
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

function FlakyPreviewBody({
  rows,
  windowDays,
}: {
  readonly rows: readonly FlakyTestRow[];
  readonly windowDays: WindowDays;
}): React.JSX.Element {
  if (rows.length === 0) {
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
  rows,
}: {
  readonly rows: readonly RunSummaryRow[];
}): React.JSX.Element {
  if (rows.length === 0) {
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
  const executions = useQuery(
    trpc.overview.executions.queryOptions({ windowDays }, CANCELLABLE),
  );
  const matrix = useQuery(
    trpc.overview.matrix.queryOptions({ windowDays }, CANCELLABLE),
  );
  const evalSuites = useQuery(trpc.evals.suites.queryOptions({ windowDays }));
  const flakes = useQuery(
    trpc.flakes.list.queryOptions({ windowDays, limit: 6 }, CANCELLABLE),
  );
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
        <QueryPanel
          query={summary}
          noun="overview"
          loading="Loading test analytics overview…"
        >
          {(data) => (
            <OverviewSummaryStrip
              data={data}
              executions={executions}
              windowDays={windowDays}
            />
          )}
        </QueryPanel>

        <ReadinessMatrixSection query={matrix} windowDays={windowDays} />

        <div className="te-two-col">
          <CoverageScopesPreview query={summary} windowDays={windowDays} />
          <Section
            title="Eval scorecards"
            count={evalSuites.data?.length}
            actions={
              <Link
                to="/evals"
                search={{ window: windowDays }}
                className="te-link"
              >
                All evals
              </Link>
            }
          >
            <QueryPanel
              query={evalSuites}
              noun="evals"
              loading="Loading eval suites…"
            >
              {(suites) => <EvalsPreviewBody suites={suites} />}
            </QueryPanel>
          </Section>
        </div>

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
          <QueryPanel query={flakes} noun="flaky tests">
            {(rows) => <FlakyPreviewBody rows={rows} windowDays={windowDays} />}
          </QueryPanel>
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
          <QueryPanel query={runs} noun="runs" loading="Loading recent runs…">
            {(rows) => <RecentRunsPreviewBody rows={rows} />}
          </QueryPanel>
        </Section>
      </main>
    </>
  );
}
