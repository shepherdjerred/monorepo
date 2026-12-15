import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Banner,
  Chip,
  DataTable,
  DescriptionList,
  ExactTime,
  FigureStrip,
  HeaderBar,
  RelativeTime,
  Section,
  Sparkline,
  State,
  StatusGlyph,
  Tabs,
  formatCount,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  EVAL_CADENCE_LABELS,
  WindowTabs,
  evalStatusSeverity,
  formatEvalMetric,
  formatMs,
  shortSha,
  statusSeverity,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  EvalCaseRow,
  EvalMetricRow,
  EvalSuiteSummary,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const CADENCE_TABS: readonly {
  readonly value: string;
  readonly label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "scheduled", label: "Scheduled" },
  { value: "manual", label: "Manual" },
];

const METRIC_COLUMNS: readonly DataTableColumn<EvalMetricRow>[] = [
  {
    key: "name",
    header: "Metric",
    fill: true,
    sortValue: (row) => row.name,
    render: (row) => <span className="te-mono">{row.name}</span>,
  },
  {
    key: "value",
    header: "Value",
    align: "right",
    sortValue: (row) => row.value,
    render: (row) => (
      <span className="te-mono">{formatEvalMetric(row.value, row.unit)}</span>
    ),
  },
  {
    key: "threshold",
    header: "Threshold",
    align: "right",
    sortValue: (row) => row.threshold ?? -1,
    render: (row) => {
      if (row.threshold === null) return <span className="te-subtle">—</span>;
      const op =
        row.comparator === "lte" ? "≤" : row.comparator === "eq" ? "=" : "≥";
      return (
        <span className="te-mono">
          {op} {formatEvalMetric(row.threshold, row.unit)}
        </span>
      );
    },
  },
  {
    key: "passed",
    header: "Result",
    align: "right",
    sortValue: (row) => (row.passed ? 1 : 0),
    render: (row) => (
      <Chip severity={row.passed ? "ok" : "error"}>
        {row.passed ? "pass" : "fail"}
      </Chip>
    ),
  },
];

const CASE_COLUMNS: readonly DataTableColumn<EvalCaseRow>[] = [
  {
    key: "caseName",
    header: "Case",
    fill: true,
    sortValue: (row) => row.caseName,
    render: (row) => <span className="te-mono">{row.caseName}</span>,
  },
  {
    key: "status",
    header: "Status",
    sortValue: (row) => row.status,
    render: (row) => (
      <StatusGlyph severity={statusSeverity(row.status)} label={row.status} />
    ),
  },
  {
    key: "score",
    header: "Score",
    align: "right",
    sortValue: (row) => row.score ?? -1,
    render: (row) => (
      <span className="te-mono">
        {row.score === null ? "—" : row.score.toFixed(3)}
      </span>
    ),
  },
  {
    key: "durationMs",
    header: "Duration",
    align: "right",
    sortValue: (row) => row.durationMs,
    render: (row) => (
      <span className="te-mono">{formatMs(row.durationMs)}</span>
    ),
  },
  {
    key: "detail",
    header: "Detail",
    fill: true,
    render: (row) => <span className="te-subtle">{row.detail ?? "—"}</span>,
  },
];

function EvalRunDetailExpanded({
  evalRunId,
}: {
  readonly evalRunId: string;
}): React.JSX.Element {
  const trpc = useTRPC();
  const detail = useQuery(trpc.evals.detail.queryOptions({ id: evalRunId }));

  if (detail.isPending) {
    return (
      <div className="te-expanded-detail">
        <State kind="loading">Loading eval run breakdown…</State>
      </div>
    );
  }
  if (detail.isError) {
    return (
      <div className="te-expanded-detail">
        <State kind="error">
          Failed to load eval detail: {detail.error.message}
        </State>
      </div>
    );
  }

  const { run, metrics, cases } = detail.data;
  return (
    <div className="te-expanded-detail">
      <DescriptionList
        label={`Latest run metadata for ${run.suite}`}
        items={[
          { label: "Target", value: run.target ?? "—", mono: true },
          { label: "Branch", value: run.branch, mono: true },
          { label: "Commit", value: shortSha(run.commitSha), mono: true },
          { label: "Duration", value: formatMs(run.durationMs), mono: true },
          { label: "Started", value: <ExactTime value={run.startedAt} /> },
          {
            label: "S3 archive",
            value: run.s3Prefix ?? "—",
            mono: true,
            wide: true,
          },
        ]}
      />
      {metrics.length > 0 ? (
        <DataTable
          caption={`Metrics for ${run.suite}`}
          hideCaption
          rows={metrics}
          rowKey={(row) => row.id}
          columns={METRIC_COLUMNS}
        />
      ) : null}
      {cases.length > 0 ? (
        <DataTable
          caption={`Cases for ${run.suite}`}
          hideCaption
          rows={cases}
          rowKey={(row) => row.id}
          columns={CASE_COLUMNS}
        />
      ) : null}
    </div>
  );
}

const SUITE_COLUMNS: readonly DataTableColumn<EvalSuiteSummary>[] = [
  {
    key: "suite",
    header: "Suite",
    fill: true,
    sortValue: (row) => row.suite,
    render: (row) => (
      <div className="te-case-cell">
        <span className="te-case-name">{row.suite}</span>
        <span className="te-case-suite">
          {row.workspace}
          {row.target === null ? "" : ` · ${row.target}`}
        </span>
      </div>
    ),
  },
  {
    key: "cadence",
    header: "Cadence",
    sortValue: (row) => row.cadence,
    render: (row) => (
      <Chip severity={row.cadence === "scheduled" ? "info" : "unknown"}>
        {EVAL_CADENCE_LABELS[row.cadence]}
      </Chip>
    ),
  },
  {
    key: "status",
    header: "Status",
    sortValue: (row) => row.latestStatus,
    render: (row) => (
      <span className="te-inline">
        <StatusGlyph
          severity={evalStatusSeverity(row.latestStatus)}
          label={row.latestStatus}
        />
        {row.stale ? <Chip severity="warning">Stale (&gt;7d)</Chip> : null}
      </span>
    ),
  },
  {
    key: "metric",
    header: "Primary metric",
    align: "right",
    sortValue: (row) => row.primaryMetricValue,
    render: (row) => (
      <span className="te-mono">
        {formatEvalMetric(row.primaryMetricValue, row.primaryMetricUnit)}
        {row.primaryThreshold === null ? null : (
          <span className="te-subtle">
            {" "}
            / ≥ {formatEvalMetric(row.primaryThreshold, row.primaryMetricUnit)}
          </span>
        )}
      </span>
    ),
  },
  {
    key: "trend",
    header: "Trend",
    align: "right",
    render: (row) =>
      row.trend.length < 2 ? (
        <span className="te-subtle">—</span>
      ) : (
        <Sparkline
          values={row.trend.map((point) => point.value)}
          width={80}
          height={22}
          severity={evalStatusSeverity(row.latestStatus)}
          label={`${row.suite} metric trend`}
        />
      ),
  },
  {
    key: "runs",
    header: "Runs",
    align: "right",
    sortValue: (row) => row.runCount,
    render: (row) => <span className="te-mono">{row.runCount}</span>,
  },
  {
    key: "lastRun",
    header: "Last run",
    align: "right",
    sortValue: (row) => row.latestStartedAt,
    render: (row) => <RelativeTime value={row.latestStartedAt} />,
  },
];

export function EvalsPage(): React.JSX.Element {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const search = useSearch({ from: "/evals" });
  const windowDays: WindowDays = search.window;
  const [cadenceFilter, setCadenceFilter] = useState("all");

  const suitesQuery = useQuery(trpc.evals.suites.queryOptions({ windowDays }));
  const allSuites = suitesQuery.data ?? [];
  const filteredSuites =
    cadenceFilter === "all"
      ? allSuites
      : allSuites.filter((suite) => suite.cadence === cadenceFilter);

  const passingCount = allSuites.filter(
    (suite) => suite.latestStatus === "passed",
  ).length;
  const staleSuites = allSuites.filter((suite) => suite.stale);
  const scheduledCount = allSuites.filter(
    (suite) => suite.cadence === "scheduled",
  ).length;
  const manualCount = allSuites.length - scheduledCount;

  return (
    <>
      <HeaderBar
        title="Evals"
        meta={`${String(allSuites.length)} suites · Last ${String(windowDays)} days`}
        tabs={
          <WindowTabs
            value={windowDays}
            onChange={(next) => {
              void navigate({ to: "/evals", search: { window: next } });
            }}
          />
        }
      />
      <main id="main" className="te-stack">
        <FigureStrip
          label="Eval suite summary"
          figures={[
            {
              label: "Eval suites",
              value: formatCount(allSuites.length),
              hint: `${String(scheduledCount)} scheduled · ${String(manualCount)} manual`,
            },
            {
              label: "Passing",
              value:
                allSuites.length === 0
                  ? "—"
                  : `${String(passingCount)}/${String(allSuites.length)}`,
              severity:
                allSuites.length === 0
                  ? "unknown"
                  : passingCount === allSuites.length
                    ? "ok"
                    : "error",
            },
            {
              label: "Stale (>7d)",
              value: formatCount(staleSuites.length),
              severity: staleSuites.length === 0 ? "ok" : "warning",
            },
            {
              label: "Total runs",
              value: formatCount(
                allSuites.reduce((sum, suite) => sum + suite.runCount, 0),
              ),
              hint: `Last ${String(windowDays)} days`,
            },
          ]}
        />

        {staleSuites.length > 0 ? (
          <Banner severity="warning">
            {String(staleSuites.length)} eval suite
            {staleSuites.length === 1 ? " has" : "s have"} not reported in over
            7 days: {staleSuites.map((suite) => suite.suite).join(", ")}.
          </Banner>
        ) : null}

        <Section title="Eval suites" count={filteredSuites.length}>
          <div className="te-filter-strip">
            <Tabs
              label="Filter by cadence"
              value={cadenceFilter}
              onChange={setCadenceFilter}
              options={CADENCE_TABS}
            />
            <span className="te-subtle">
              Expand any row to inspect rubric metrics and per-case results
            </span>
          </div>
          {suitesQuery.isPending ? (
            <State kind="loading">Loading eval suites…</State>
          ) : suitesQuery.isError ? (
            <State kind="error">
              Failed to load eval suites: {suitesQuery.error.message}
            </State>
          ) : filteredSuites.length === 0 ? (
            <State kind="empty">
              No eval runs recorded for this filter. Scheduled Temporal evals
              and opt-in manual harnesses POST to{" "}
              <span className="te-mono">/api/ingest/eval</span>.
            </State>
          ) : (
            <DataTable
              caption="Evaluation suites"
              hideCaption
              rows={filteredSuites}
              rowKey={(row) => row.suite}
              rowLabel={(row) => `${row.suite} (${row.workspace})`}
              columns={SUITE_COLUMNS}
              searchText={(row) =>
                `${row.suite} ${row.workspace} ${row.target ?? ""} ${row.primaryMetricName}`
              }
              searchPlaceholder="Filter suites, workspaces, or targets…"
              defaultSort={{ key: "lastRun", direction: "descending" }}
              renderExpanded={(row) => (
                <EvalRunDetailExpanded evalRunId={row.latestRunId} />
              )}
            />
          )}
        </Section>
      </main>
    </>
  );
}
