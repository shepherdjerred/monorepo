import { Chip, Meter, type DataTableColumn } from "@shepherdjerred/console-ui";
import {
  branchCommitColumn,
  pipelineLinkColumn,
  relativeTimeColumn,
  workspaceFormatColumns,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import {
  coverageSeverity,
  formatPct,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  CoverageTrendPoint,
  WorkspaceCoverageComparisonRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const TREND_COLUMNS: readonly DataTableColumn<CoverageTrendPoint>[] = [
  pipelineLinkColumn((row) => row.runId),
  branchCommitColumn(),
  {
    key: "linePct",
    header: "Lines",
    align: "right",
    sortValue: (row) => row.linePct,
    render: (row) => (
      <Chip severity={coverageSeverity(row.linePct)}>
        {formatPct(row.linePct)}
      </Chip>
    ),
  },
  {
    key: "functionPct",
    header: "Functions",
    align: "right",
    sortValue: (row) => row.functionPct,
    render: (row) => (
      <span className="te-mono">{formatPct(row.functionPct)}</span>
    ),
  },
  {
    key: "branchPct",
    header: "Branches",
    align: "right",
    sortValue: (row) => row.branchPct,
    render: (row) => (
      <span className="te-mono">{formatPct(row.branchPct)}</span>
    ),
  },
  relativeTimeColumn("startedAt", "Started", (row) => row.startedAt),
];

function coverageCell(pct: number | null, label: string): React.JSX.Element {
  if (pct === null) {
    return <span className="te-subtle">—</span>;
  }
  return (
    <Meter
      value={pct}
      max={100}
      severity={coverageSeverity(pct)}
      label={label}
      text={formatPct(pct)}
    />
  );
}

const COMPARISON_COLUMNS: readonly DataTableColumn<WorkspaceCoverageComparisonRow>[] =
  [
    ...workspaceFormatColumns<WorkspaceCoverageComparisonRow>(),
    {
      key: "unitLinePct",
      header: "Unit lines",
      align: "right",
      sortValue: (row) => row.unitLinePct ?? -1,
      render: (row) =>
        coverageCell(row.unitLinePct, `${row.workspace} unit line coverage`),
    },
    {
      key: "browserLinePct",
      header: "Browser lines",
      align: "right",
      sortValue: (row) => row.browserLinePct ?? -1,
      render: (row) =>
        coverageCell(
          row.browserLinePct,
          `${row.workspace} browser line coverage`,
        ),
    },
    {
      key: "extendedLinePct",
      header: "Extended lines",
      align: "right",
      sortValue: (row) => row.extendedLinePct ?? -1,
      render: (row) =>
        coverageCell(
          row.extendedLinePct,
          `${row.workspace} extended line coverage`,
        ),
    },
  ];

export const COVERAGE_COLUMNS = {
  trend: TREND_COLUMNS,
  comparison: COMPARISON_COLUMNS,
};
