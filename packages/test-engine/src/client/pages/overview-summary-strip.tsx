import { Link } from "@tanstack/react-router";
import {
  FigureStrip,
  formatCount,
  type Severity,
} from "@shepherdjerred/console-ui";
import {
  coverageSeverity,
  formatDeltaPct,
  formatPct,
  passRateSeverity,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  OverviewSummary,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import type { OverviewExecutionStats } from "@shepherdjerred/test-engine/shared/execution-stats.ts";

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

type ExecutionStatsQuery = {
  readonly data: OverviewExecutionStats | undefined;
  readonly isError: boolean;
};

/** Loads after the other figures, so it says when it is late or missing. */
function flakyTestsFigure({ data, isError }: ExecutionStatsQuery): {
  readonly value: string;
  readonly hint: string;
  readonly severity: Severity;
} {
  if (data === undefined) {
    return {
      value: "—",
      hint: isError ? "Failed to load" : "Counting executions…",
      severity: "unknown",
    };
  }
  return {
    value: formatCount(data.flakyTestCount),
    hint: `${formatCount(data.totalExecutions)} executions`,
    severity: data.flakyTestCount === 0 ? "ok" : "warning",
  };
}

export function OverviewSummaryStrip({
  data,
  executions,
  windowDays,
}: {
  readonly data: OverviewSummary;
  readonly executions: ExecutionStatsQuery;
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
          ...flakyTestsFigure(executions),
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
