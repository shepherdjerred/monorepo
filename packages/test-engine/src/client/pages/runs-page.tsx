import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Chip,
  DataTable,
  HeaderBar,
  Section,
  type DataTableColumn,
  type DataTableFilter,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import {
  branchCommitColumn,
  buildTestClassFilter,
  buildTriggerFilter,
  durationColumn,
  pipelineLinkColumn,
  relativeTimeColumn,
  statusColumn,
  testClassColumn,
  triggerColumn,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import { RunRowContextMenu } from "@shepherdjerred/test-engine/client/row-context-menu.tsx";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  coverageSeverity,
  TableQueryNotices,
  emptyTableMessage,
  formatPct,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import { countFor } from "@shepherdjerred/test-engine/client/query-state.tsx";
import {
  RunStatusSchema,
  type RunStatus,
  type RunSummaryRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  ...RunStatusSchema.options.map((status) => ({
    value: status,
    label: status,
  })),
];

const COLUMNS: readonly DataTableColumn<RunSummaryRow>[] = [
  pipelineLinkColumn((row) => row.id),
  testClassColumn(),
  triggerColumn(),
  statusColumn(),
  branchCommitColumn({ header: "Branch / Commit", showPr: true, fill: false }),
  {
    key: "cases",
    header: "Tests",
    align: "right",
    sortValue: (row) => row.totalCases,
    render: (row) => (
      <span className="te-mono">
        {row.passedCases}/{row.totalCases}
        {row.failedCases > 0 ? ` · ${String(row.failedCases)} fail` : ""}
        {row.flakyCases > 0 ? ` · ${String(row.flakyCases)} flaky` : ""}
      </span>
    ),
  },
  {
    key: "coverage",
    header: "Coverage",
    align: "right",
    sortValue: (row) => row.lineCoveragePct,
    render: (row) =>
      row.lineCoveragePct === null ? (
        <span className="te-subtle">—</span>
      ) : (
        <Chip severity={coverageSeverity(row.lineCoveragePct)}>
          {formatPct(row.lineCoveragePct)}
        </Chip>
      ),
  },
  durationColumn(),
  relativeTimeColumn("startedAt", "Started", (row) => row.startedAt),
];

export function RunsPage(): React.JSX.Element {
  const trpc = useTRPC();
  const navigate = useNavigate({ from: "/runs" });
  const search = useSearch({ from: "/runs" });

  const runs = Loaded.fromQuery(
    useQuery(
      trpc.runs.list.queryOptions({
        workflow: search.workflow,
        branch: search.branch,
        status: search.status,
        testClass: search.testClass,
        trigger: search.trigger,
        limit: 100,
      }),
    ),
  );

  const setStatus = (next: string): void => {
    const parsed = RunStatusSchema.safeParse(next);
    const status: RunStatus | undefined = parsed.success
      ? parsed.data
      : undefined;
    void navigate({
      to: "/runs",
      search: (previous) => ({ ...previous, status }),
    });
  };

  const rows: readonly RunSummaryRow[] = Loaded.getOrElse(runs, []);
  const filters: readonly DataTableFilter[] = [
    buildTestClassFilter(search.testClass, (testClass) => {
      void navigate({
        to: "/runs",
        search: (previous) => ({ ...previous, testClass }),
      });
    }),
    buildTriggerFilter(search.trigger, (trigger) => {
      void navigate({
        to: "/runs",
        search: (previous) => ({ ...previous, trigger }),
      });
    }),
    {
      key: "status",
      label: "Status",
      value: search.status ?? "",
      defaultValue: "",
      onChange: setStatus,
      options: STATUS_OPTIONS,
    },
  ];

  const emptyMessage = "No test runs match the current filters.";

  return (
    <>
      <HeaderBar
        title="Runs"
        meta={
          Loaded.getOrElse(runs, undefined) === undefined
            ? undefined
            : `${String(rows.length)} runs`
        }
      />
      <main id="main">
        <Section title="Ingested test runs" count={countFor(runs, rows.length)}>
          <TableQueryNotices
            value={runs}
            noun="runs"
            empty={emptyMessage}
            rowCount={rows.length}
          />
          <RunRowContextMenu rows={rows}>
            <DataTable
              caption="Test runs"
              hideCaption
              emptyMessage={emptyTableMessage(runs, "runs", emptyMessage)}
              rows={rows}
              rowKey={(row) => row.id}
              columns={COLUMNS}
              filters={filters}
              keyboardNavigation
              exportFilename="test-engine-runs"
              searchText={(row) =>
                `${String(row.pipelineNumber)} ${row.workflow} ${row.testClass} ${row.trigger} ${row.branch} ${row.commitSha}`
              }
              searchPlaceholder="Filter by pipeline, workflow, class, trigger, branch, or SHA…"
              defaultSort={{ key: "startedAt", direction: "descending" }}
            />
          </RunRowContextMenu>
        </Section>
      </main>
    </>
  );
}
