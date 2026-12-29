import { useQuery } from "@tanstack/react-query";
import {
  Chip,
  DataTable,
  DescriptionList,
  ExactTime,
  StatusGlyph,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  LoadedRegion,
  formatEvalMetric,
  formatMs,
  shortSha,
  statusSeverity,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  EvalCaseRow,
  EvalMetricRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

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

export function EvalRunDetailExpanded({
  evalRunId,
}: {
  readonly evalRunId: string;
}): React.JSX.Element {
  const trpc = useTRPC();
  const detail = Loaded.fromQuery(
    useQuery(trpc.evals.detail.queryOptions({ id: evalRunId })),
  );

  return (
    <div className="te-expanded-detail">
      <LoadedRegion
        value={detail}
        loading="Loading eval run breakdown…"
        errorLabel="eval detail"
      >
        {({ run, metrics, cases }) => (
          <>
            <DescriptionList
              label={`Latest run metadata for ${run.suite}`}
              items={[
                { label: "Target", value: run.target ?? "—", mono: true },
                { label: "Branch", value: run.branch, mono: true },
                { label: "Commit", value: shortSha(run.commitSha), mono: true },
                {
                  label: "Duration",
                  value: formatMs(run.durationMs),
                  mono: true,
                },
                {
                  label: "Started",
                  value: <ExactTime value={run.startedAt} />,
                },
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
                exportFilename={`test-engine-eval-${run.suite}-metrics`}
              />
            ) : null}
            {cases.length > 0 ? (
              <DataTable
                caption={`Cases for ${run.suite}`}
                hideCaption
                rows={cases}
                rowKey={(row) => row.id}
                columns={CASE_COLUMNS}
                exportFilename={`test-engine-eval-${run.suite}-cases`}
              />
            ) : null}
          </>
        )}
      </LoadedRegion>
    </div>
  );
}
