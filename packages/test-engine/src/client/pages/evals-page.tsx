import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Banner,
  Chip,
  DataTable,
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
import { Loaded } from "@shepherdjerred/loaded";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  EVAL_CADENCE_LABELS,
  LoadedRegion,
  WindowTabs,
  evalStatusSeverity,
  formatEvalMetric,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  EvalSuiteSummary,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import { EvalRunDetailExpanded } from "./eval-run-detail.tsx";

const CADENCE_TABS: readonly {
  readonly value: string;
  readonly label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "scheduled", label: "Scheduled" },
  { value: "manual", label: "Manual" },
];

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

  const suitesQuery = Loaded.fromQuery(
    useQuery(trpc.evals.suites.queryOptions({ windowDays })),
  );
  const allSuites: readonly EvalSuiteSummary[] = Loaded.getOrElse(
    suitesQuery,
    [],
  );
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
          <LoadedRegion
            value={suitesQuery}
            loading="Loading eval suites…"
            errorLabel="eval suites"
          >
            {() =>
              filteredSuites.length === 0 ? (
                <State kind="empty">
                  No eval runs recorded for this filter. Scheduled Temporal
                  evals and opt-in manual harnesses POST to{" "}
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
                  keyboardNavigation
                  exportFilename="test-engine-eval-suites"
                  searchText={(row) =>
                    `${row.suite} ${row.workspace} ${row.target ?? ""} ${row.primaryMetricName}`
                  }
                  searchPlaceholder="Filter suites, workspaces, or targets…"
                  defaultSort={{ key: "lastRun", direction: "descending" }}
                  renderExpanded={(row) => (
                    <EvalRunDetailExpanded evalRunId={row.latestRunId} />
                  )}
                />
              )
            }
          </LoadedRegion>
        </Section>
      </main>
    </>
  );
}
