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
import { Loaded } from "@shepherdjerred/loaded";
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
  RunRowContextMenu,
  TestCaseContextMenu,
} from "@shepherdjerred/test-engine/client/row-context-menu.tsx";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  COVERAGE_SCOPE_LABELS,
  EVAL_CADENCE_LABELS,
  LoadedRegion,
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
}: {
  readonly suites: Loaded<readonly EvalSuiteSummary[]>;
}): React.JSX.Element {
  return (
    <LoadedRegion
      value={suites}
      loading="Loading eval suites…"
      errorLabel="evals"
    >
      {(rows) =>
        rows.length === 0 ? (
          <State kind="empty">
            No eval runs ingested yet. Scheduled weekly and opt-in manual evals
            report to <span className="te-mono">/api/ingest/eval</span>.
          </State>
        ) : (
          <div className="te-eval-list">
            {rows.slice(0, 5).map((suite) => (
              <div key={suite.suite} className="te-eval-row">
                <div className="te-inline-wrap">
                  <StatusGlyph
                    severity={evalStatusSeverity(suite.latestStatus)}
                    label={<span className="te-case-name">{suite.suite}</span>}
                  />
                  <Chip
                    severity={
                      suite.cadence === "scheduled" ? "info" : "unknown"
                    }
                  >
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
        )
      }
    </LoadedRegion>
  );
}

function FlakyPreviewBody({
  flakes,
  windowDays,
}: {
  readonly flakes: Loaded<readonly FlakyTestRow[]>;
  readonly windowDays: WindowDays;
}): React.JSX.Element {
  return (
    <LoadedRegion
      value={flakes}
      loading="Loading flaky tests…"
      errorLabel="flaky tests"
    >
      {(rows) =>
        rows.length === 0 ? (
          <State kind="empty">
            No flaky tests detected in the last {String(windowDays)} days.
          </State>
        ) : (
          <TestCaseContextMenu rows={rows} getKey={(row) => row.testCaseId}>
            <DataTable
              caption="Top flaky tests"
              hideCaption
              rows={rows}
              rowKey={(row) => row.testCaseId}
              columns={FLAKY_COLUMNS}
              keyboardNavigation
              exportFilename="test-engine-top-flaky"
              defaultSort={{ key: "flakeRate", direction: "descending" }}
            />
          </TestCaseContextMenu>
        )
      }
    </LoadedRegion>
  );
}

function RecentRunsPreviewBody({
  runs,
}: {
  readonly runs: Loaded<readonly RunSummaryRow[]>;
}): React.JSX.Element {
  return (
    <LoadedRegion value={runs} loading="Loading recent runs…" errorLabel="runs">
      {(rows) =>
        rows.length === 0 ? (
          <State kind="empty">
            No test runs have been ingested yet. POST to{" "}
            <span className="te-mono">/api/ingest/run</span> to begin.
          </State>
        ) : (
          <RunRowContextMenu rows={rows}>
            <DataTable
              caption="Recent test runs"
              hideCaption
              rows={rows}
              rowKey={(row) => row.id}
              columns={RECENT_RUN_COLUMNS}
              keyboardNavigation
              exportFilename="test-engine-recent-runs"
            />
          </RunRowContextMenu>
        )
      }
    </LoadedRegion>
  );
}

export function OverviewPage(): React.JSX.Element {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const search = useSearch({ from: "/" });
  const windowDays: WindowDays = search.window;

  const summary = Loaded.fromQuery(
    useQuery(trpc.overview.summary.queryOptions({ windowDays })),
  );
  const matrix = Loaded.fromQuery(
    useQuery(trpc.overview.matrix.queryOptions({ windowDays })),
  );
  const evalSuites = Loaded.fromQuery(
    useQuery(trpc.evals.suites.queryOptions({ windowDays })),
  );
  const flakes = Loaded.fromQuery(
    useQuery(trpc.flakes.list.queryOptions({ windowDays, limit: 6 })),
  );
  const runs = Loaded.fromQuery(
    useQuery(trpc.runs.list.queryOptions({ limit: 8 })),
  );

  const summaryData = Loaded.getOrElse(summary, undefined);
  const evalSuitesData = Loaded.getOrElse(evalSuites, undefined);
  const flakesData = Loaded.getOrElse(flakes, undefined);
  const runsData = Loaded.getOrElse(runs, undefined);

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
        <LoadedRegion
          value={summary}
          loading="Loading test analytics overview…"
          errorLabel="overview"
        >
          {(data) => (
            <OverviewSummaryStrip data={data} windowDays={windowDays} />
          )}
        </LoadedRegion>

        <ReadinessMatrixSection matrix={matrix} windowDays={windowDays} />

        <div className="te-two-col">
          <CoverageScopesPreview
            scopes={summaryData?.coverageByScope ?? EMPTY_SCOPES}
            windowDays={windowDays}
          />
          <Section
            title="Eval scorecards"
            count={evalSuitesData?.length}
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
            <EvalsPreviewBody suites={evalSuites} />
          </Section>
        </div>

        <Section
          title="Top flaky tests"
          count={flakesData?.length}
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
          <FlakyPreviewBody flakes={flakes} windowDays={windowDays} />
        </Section>

        <Section
          title="Recent runs"
          count={runsData?.length}
          actions={
            <Link to="/runs" search={{}} className="te-link">
              All runs
            </Link>
          }
        >
          <RecentRunsPreviewBody runs={runs} />
        </Section>
      </main>
    </>
  );
}
