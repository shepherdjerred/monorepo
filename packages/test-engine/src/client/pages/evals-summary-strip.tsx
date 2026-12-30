import { FigureStrip, formatCount } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { figuresFor } from "@shepherdjerred/test-engine/client/query-state.tsx";
import type {
  EvalSuiteSummary,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

export function EvalsSummaryStrip({
  query,
  windowDays,
}: {
  readonly query: Loaded<readonly EvalSuiteSummary[]>;
  readonly windowDays: WindowDays;
}): React.JSX.Element {
  const allSuites: readonly EvalSuiteSummary[] = Loaded.getOrElse(query, []);
  const passingCount = allSuites.filter(
    (suite) => suite.latestStatus === "passed",
  ).length;
  const staleSuites = allSuites.filter((suite) => suite.stale);
  const scheduledCount = allSuites.filter(
    (suite) => suite.cadence === "scheduled",
  ).length;
  const manualCount = allSuites.length - scheduledCount;

  return (
    <FigureStrip
      label="Eval suite summary"
      figures={figuresFor(query, [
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
      ])}
    />
  );
}
