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
import type {
  CoverageTrendPoint,
  WorkspaceCoverageRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

function metricFigure(
  label: string,
  pct: number | null | undefined,
  counts: string | undefined,
): Figure {
  return {
    label,
    value: formatPct(pct ?? null),
    hint: counts,
    severity: coverageSeverity(pct ?? null),
  };
}

function covered(part: number, total: number): string {
  return `${formatCount(part)} / ${formatCount(total)}`;
}

function latestRunFigures(
  scopeLabel: string,
  latest: CoverageTrendPoint | undefined,
): readonly Figure[] {
  if (latest === undefined) {
    return [
      metricFigure(`${scopeLabel} lines`, null, "No runs"),
      metricFigure("Functions", null, undefined),
      metricFigure("Branches", null, undefined),
    ];
  }
  return [
    metricFigure(
      `${scopeLabel} lines`,
      latest.linePct,
      covered(latest.linesCovered, latest.linesTotal),
    ),
    metricFigure(
      "Functions",
      latest.functionPct,
      covered(latest.functionsCovered, latest.functionsTotal),
    ),
    metricFigure(
      "Branches",
      latest.branchPct,
      covered(latest.branchesCovered, latest.branchesTotal),
    ),
  ];
}

/** One scope's latest run, and how many workspaces and snapshots it has. */
export function CoverageSummaryStrip({
  scopeLabel,
  trends,
  workspaces,
}: {
  readonly scopeLabel: string;
  readonly trends: Loaded<readonly CoverageTrendPoint[]>;
  readonly workspaces: Loaded<readonly WorkspaceCoverageRow[]>;
}): React.JSX.Element {
  const trendRows = Loaded.getOrElse(trends, undefined);
  const workspaceRows = Loaded.getOrElse(workspaces, undefined);
  return (
    <FigureStrip
      label={`${scopeLabel} coverage summary`}
      figures={[
        ...figuresFor(trends, latestRunFigures(scopeLabel, trendRows?.at(-1))),
        ...figuresFor(workspaces, [
          {
            label: "Workspaces",
            value: formatCount(workspaceRows?.length ?? 0),
            hint:
              trendRows === undefined
                ? undefined
                : `${String(trendRows.length)} snapshots`,
          },
        ]),
      ]}
    />
  );
}
