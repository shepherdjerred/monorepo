import {
  FigureStrip,
  formatCount,
  type Figure,
} from "@shepherdjerred/console-ui";
import {
  coverageSeverity,
  formatPct,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import {
  figuresFor,
  type QueryState,
} from "@shepherdjerred/test-engine/client/query-state.tsx";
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
  readonly trends: QueryState<readonly CoverageTrendPoint[]>;
  readonly workspaces: QueryState<readonly WorkspaceCoverageRow[]>;
}): React.JSX.Element {
  return (
    <FigureStrip
      label={`${scopeLabel} coverage summary`}
      figures={[
        ...figuresFor(
          trends,
          latestRunFigures(scopeLabel, trends.data?.at(-1)),
        ),
        ...figuresFor(workspaces, [
          {
            label: "Workspaces",
            value: formatCount(workspaces.data?.length ?? 0),
            hint:
              trends.data === undefined
                ? undefined
                : `${String(trends.data.length)} snapshots`,
          },
        ]),
      ]}
    />
  );
}
