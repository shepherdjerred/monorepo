import {
  FigureStrip,
  formatCount,
  type Figure,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import {
  coverageSeverity,
  formatPct,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import { figuresFor } from "@shepherdjerred/test-engine/client/query-state.tsx";
import type { WorkspaceHealthRow } from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

/** The summary figures over every workspace, whatever the class filter. */
function workspaceFigures(
  allRows: readonly WorkspaceHealthRow[],
): readonly Figure[] {
  const healthyCount = allRows.filter(
    (row) =>
      row.classes.every((entry) => entry.status === "passed") &&
      row.evals.every((entry) => entry.status === "passed"),
  ).length;
  const flakyWorkspaceCount = allRows.filter(
    (row) => row.flakyCount > 0,
  ).length;
  const coveredRows = allRows.filter((row) => row.unitCoveragePct !== null);
  const avgUnitCov =
    coveredRows.length === 0
      ? null
      : coveredRows.reduce((sum, row) => sum + (row.unitCoveragePct ?? 0), 0) /
        coveredRows.length;

  return [
    {
      label: "Workspaces tracked",
      value: formatCount(allRows.length),
    },
    {
      label: "All classes green",
      value: formatCount(healthyCount),
      hint: `of ${formatCount(allRows.length)}`,
      severity:
        allRows.length === 0
          ? "unknown"
          : healthyCount === allRows.length
            ? "ok"
            : "warning",
    },
    {
      label: "With flakes",
      value: formatCount(flakyWorkspaceCount),
      severity: flakyWorkspaceCount === 0 ? "ok" : "warning",
    },
    {
      label: "Mean unit coverage",
      value: formatPct(avgUnitCov),
      severity: coverageSeverity(avgUnitCov),
    },
  ];
}

export function WorkspacesSummaryStrip({
  query,
}: {
  readonly query: Loaded<readonly WorkspaceHealthRow[]>;
}): React.JSX.Element {
  return (
    <FigureStrip
      label="Workspace health summary"
      figures={figuresFor(query, workspaceFigures(Loaded.getOrElse(query, [])))}
    />
  );
}
