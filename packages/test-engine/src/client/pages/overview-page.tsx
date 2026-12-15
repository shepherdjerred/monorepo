import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  Chip,
  DataTable,
  FigureStrip,
  HeaderBar,
  Meter,
  RelativeTime,
  Section,
  Sparkline,
  State,
  StatusGlyph,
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
  testClassColumn,
  triggerColumn,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  COVERAGE_SCOPE_LABELS,
  EVAL_CADENCE_LABELS,
  WindowTabs,
  coverageSeverity,
  evalStatusSeverity,
  formatDeltaPct,
  formatEvalMetric,
  formatPct,
  passRateSeverity,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  CoverageScopeSummary,
  EvalSuiteSummary,
  FlakyTestRow,
  OverviewSummary,
  RunSummaryRow,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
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

const EMPTY_SCOPES: readonly CoverageScopeSummary[] = (
  ["unit", "browser", "extended"] as const
).map((scope) => ({
  scope,
  latestLinePct: null,
  deltaLinePct: null,
  workspaceCount: 0,
  latestRunId: null,
  latestStartedAt: null,
}));

function nightlySeverity(passed: number, total: number): Severity {
  if (total === 0) return "unknown";
  if (passed === total) return "ok";
  return passed === 0 ? "error" : "warning";
}

function evalsSummarySeverity(
  passing: number,
  total: number,
  stale: number,
): Severity {
  if (total === 0) return "unknown";
  if (passing < total) return "error";
  return stale > 0 ? "warning" : "ok";
}

function OverviewSummaryStrip({
  data,
  windowDays,
}: {
  readonly data: OverviewSummary;
  readonly windowDays: WindowDays;
}): React.JSX.Element {
  const unitScope = data.coverageByScope.find((item) => item.scope === "unit");
  const unitPct = unitScope?.latestLinePct ?? data.latestLineCoveragePct;
  const passRate =
    data.mainTotalRuns > 0 ? data.mainPassRate : data.runPassRate;
  const passHint =
    data.mainTotalRuns > 0
      ? `${formatCount(data.mainPassedRuns)} of ${formatCount(data.mainTotalRuns)} main runs`
      : `${formatCount(data.passedRuns)} of ${formatCount(data.totalRuns)} runs`;
  const evalsHint =
    data.evalSuitesTotal === 0
      ? "No eval runs yet"
      : data.evalSuitesStale > 0
        ? `${String(data.evalSuitesStale)} stale (>7d)`
        : "All suites fresh";

  return (
    <FigureStrip
      label="Test engine readiness summary"
      figures={[
        {
          label: "Main pass rate",
          value: formatPct(passRate),
          hint: passHint,
          severity: passRateSeverity(passRate),
          href: "/runs",
        },
        {
          label: "Nightly (02:00 PT)",
          value:
            data.nightlyWorkflowCount === 0
              ? "—"
              : `${String(data.nightlyPassedCount)}/${String(data.nightlyWorkflowCount)}`,
          hint:
            data.nightlyWorkflowCount === 0
              ? "No nightly runs"
              : "Extended, coverage & smoke",
          severity: nightlySeverity(
            data.nightlyPassedCount,
            data.nightlyWorkflowCount,
          ),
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
          label: "Unit coverage",
          value: formatPct(unitPct),
          hint:
            formatDeltaPct(unitScope?.deltaLinePct ?? null) ??
            `${String(data.workspaces.length)} workspaces`,
          severity: coverageSeverity(unitPct),
          href: "/coverage",
        },
        {
          label: "Evals passing",
          value:
            data.evalSuitesTotal === 0
              ? "—"
              : `${String(data.evalSuitesPassing)}/${String(data.evalSuitesTotal)}`,
          hint: evalsHint,
          severity: evalsSummarySeverity(
            data.evalSuitesPassing,
            data.evalSuitesTotal,
            data.evalSuitesStale,
          ),
          href: "/evals",
        },
      ]}
      renderLink={(linkProps) => (
        <Link
          to={linkProps.href}
          search={linkProps.href === "/runs" ? {} : { window: windowDays }}
          className={linkProps.className}
        >
          {linkProps.children}
        </Link>
      )}
    />
  );
}

function CoverageScopesPreview({
  scopes,
  windowDays,
}: {
  readonly scopes: readonly CoverageScopeSummary[];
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
      <div className="te-scope-grid">
        {scopes.map((item) => {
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
    </Section>
  );
}

function EvalsPreviewBody({
  suites,
  isPending,
  errorMessage,
}: {
  readonly suites: readonly EvalSuiteSummary[] | undefined;
  readonly isPending: boolean;
  readonly errorMessage: string | undefined;
}): React.JSX.Element {
  if (isPending) {
    return <State kind="loading">Loading eval suites…</State>;
  }
  if (errorMessage !== undefined) {
    return <State kind="error">Failed to load evals: {errorMessage}</State>;
  }
  if (suites === undefined || suites.length === 0) {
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
  const matrix = useQuery(trpc.overview.matrix.queryOptions({ windowDays }));
  const evalSuites = useQuery(trpc.evals.suites.queryOptions({ windowDays }));
  const flakes = useQuery(
    trpc.flakes.list.queryOptions({ windowDays, limit: 6 }),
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
        {summary.isPending ? (
          <State kind="loading">Loading test analytics overview…</State>
        ) : summary.isError ? (
          <State kind="error">
            Failed to load overview: {summary.error.message}
          </State>
        ) : (
          <OverviewSummaryStrip data={summary.data} windowDays={windowDays} />
        )}

        <ReadinessMatrixSection
          rows={matrix.data}
          isPending={matrix.isPending}
          errorMessage={matrix.isError ? matrix.error.message : undefined}
          windowDays={windowDays}
        />

        <div className="te-two-col">
          <CoverageScopesPreview
            scopes={summary.data?.coverageByScope ?? EMPTY_SCOPES}
            windowDays={windowDays}
          />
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
            <EvalsPreviewBody
              suites={evalSuites.data}
              isPending={evalSuites.isPending}
              errorMessage={
                evalSuites.isError ? evalSuites.error.message : undefined
              }
            />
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
