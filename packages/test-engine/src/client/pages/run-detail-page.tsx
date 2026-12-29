import { useQuery } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import {
  BackLink,
  CodeBlock,
  DataTable,
  DescriptionList,
  ExactTime,
  FigureStrip,
  HeaderBar,
  Section,
  State,
  formatCount,
  type DataTableColumn,
  type DataTableFilter,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import {
  durationColumn,
  runnerColumn,
  statusColumn,
  testCaseColumn,
  workspaceCoverageColumns,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import { runDetailHelpers } from "@shepherdjerred/test-engine/client/repro-command.ts";
import { TestCaseContextMenu } from "@shepherdjerred/test-engine/client/row-context-menu.tsx";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  COVERAGE_SCOPE_LABELS,
  TEST_CLASS_LABELS,
  TRIGGER_LABELS,
  formatMs,
  formatPct,
  shortSha,
  statusSeverity,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type { RunExecutionRow } from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const EXECUTION_COLUMNS: readonly DataTableColumn<RunExecutionRow>[] = [
  statusColumn(),
  testCaseColumn(),
  runnerColumn(),
  {
    key: "retries",
    header: "Retries",
    align: "right",
    sortValue: (row) => row.retries,
    render: (row) => <span className="te-mono">{row.retries}</span>,
  },
  durationColumn("durationMs"),
];

const WORKSPACE_COV_COLUMNS = workspaceCoverageColumns();

function RunMetadataSection({
  run,
}: {
  readonly run: {
    readonly workflow: string;
    readonly testClass: keyof typeof TEST_CLASS_LABELS;
    readonly trigger: keyof typeof TRIGGER_LABELS;
    readonly coverageScope: keyof typeof COVERAGE_SCOPE_LABELS | null;
    readonly branch: string;
    readonly commitSha: string;
    readonly event: string;
    readonly prNumber: number | null;
    readonly startedAt: string;
    readonly s3Prefix: string | null;
  };
}): React.JSX.Element {
  return (
    <Section title="Run metadata">
      <DescriptionList
        label="Run metadata"
        items={[
          { label: "Workflow", value: run.workflow, mono: true },
          { label: "Test class", value: TEST_CLASS_LABELS[run.testClass] },
          { label: "Trigger", value: TRIGGER_LABELS[run.trigger] },
          {
            label: "Coverage scope",
            value:
              run.coverageScope === null
                ? "—"
                : COVERAGE_SCOPE_LABELS[run.coverageScope],
          },
          { label: "Branch", value: run.branch, mono: true },
          { label: "Commit", value: run.commitSha, mono: true },
          { label: "Event", value: run.event },
          {
            label: "Pull request",
            value: run.prNumber === null ? "—" : `#${String(run.prNumber)}`,
            mono: true,
          },
          { label: "Started", value: <ExactTime value={run.startedAt} /> },
          {
            label: "S3 prefix",
            value: run.s3Prefix ?? "—",
            mono: true,
            wide: true,
          },
        ]}
      />
    </Section>
  );
}

export function RunDetailPage(): React.JSX.Element {
  const { runId } = useParams({ from: "/runs/$runId" });
  const search = useSearch({ from: "/runs/$runId" });
  const navigate = useNavigate({ from: "/runs/$runId" });
  const trpc = useTRPC();

  const detail = Loaded.fromQuery(
    useQuery(trpc.runs.detail.queryOptions({ id: runId })),
  );

  const backLead = (
    <BackLink
      href="/runs"
      label="Runs"
      renderLink={(props) => (
        <Link to="/runs" search={{}} className={props.className}>
          {props.children}
        </Link>
      )}
    />
  );

  if (detail.status === "loading") {
    return (
      <>
        <HeaderBar title="Run detail" lead={backLead} />
        <main id="main">
          <State kind="loading">Loading run details…</State>
        </main>
      </>
    );
  }

  if (detail.status === "error") {
    return (
      <>
        <HeaderBar title="Run detail" lead={backLead} />
        <main id="main">
          <State kind="error">
            Failed to load run: {Loaded.messageOf(detail.errors[0].error)}
          </State>
        </main>
      </>
    );
  }

  const { run, coverage, executions } = detail.data;
  const degradedError =
    detail.status === "degraded" ? detail.errors[0] : undefined;
  const statusFilter = runDetailHelpers.resolveStatusFilter(
    search.status,
    run.failedCases,
  );
  const filteredExecutions =
    statusFilter === ""
      ? executions
      : executions.filter((item) => item.status === statusFilter);

  const filters: readonly DataTableFilter[] = [
    {
      key: "status",
      label: "Status",
      value: statusFilter,
      defaultValue: "",
      onChange: (next) => {
        void navigate({
          to: "/runs/$runId",
          params: { runId },
          search: {
            status: runDetailHelpers.nextStatusSearch(next, run.failedCases),
          },
        });
      },
      options: [
        { value: "", label: "All", count: executions.length },
        { value: "failed", label: "Failed", count: run.failedCases },
        { value: "flaky", label: "Flaky", count: run.flakyCases },
        { value: "passed", label: "Passed", count: run.passedCases },
        { value: "skipped", label: "Skipped", count: run.skippedCases },
      ],
    },
  ];

  return (
    <>
      <HeaderBar
        title={`Pipeline #${String(run.pipelineNumber)} · ${run.workflow}`}
        lead={backLead}
        meta={`${run.branch} · ${shortSha(run.commitSha)}`}
      />
      <main id="main" className="te-stack">
        {degradedError === undefined ? null : (
          <State kind="error">
            Failed to load run: {Loaded.messageOf(degradedError.error)}. Showing
            the last loaded results.
          </State>
        )}
        <FigureStrip
          label="Run execution summary"
          figures={[
            {
              label: "Status",
              value: run.status,
              severity: statusSeverity(run.status),
            },
            {
              label: "Passed",
              value: formatCount(run.passedCases),
              hint: `of ${formatCount(run.totalCases)}`,
              severity: "ok",
            },
            {
              label: "Failed",
              value: formatCount(run.failedCases),
              severity: run.failedCases > 0 ? "error" : "ok",
            },
            {
              label: "Flaky",
              value: formatCount(run.flakyCases),
              severity: run.flakyCases > 0 ? "warning" : "ok",
            },
            {
              label: "Duration",
              value: formatMs(run.durationMs),
            },
          ]}
        />

        <RunMetadataSection run={run} />

        {coverage === null ? null : (
          <Section title="Coverage" count={formatPct(coverage.linePct)}>
            <DataTable
              caption="Run workspace coverage"
              hideCaption
              rows={coverage.workspaces}
              rowKey={(row) => `${row.workspace}:${row.format}`}
              columns={WORKSPACE_COV_COLUMNS}
              keyboardNavigation
              exportFilename={`test-engine-run-${String(run.pipelineNumber)}-coverage`}
            />
          </Section>
        )}

        <Section title="Test executions" count={filteredExecutions.length}>
          {executions.length === 0 ? (
            <State kind="empty">
              No test executions recorded for this run.
            </State>
          ) : (
            <TestCaseContextMenu
              rows={filteredExecutions}
              getKey={(row) => row.id}
              pipelineNumber={run.pipelineNumber}
            >
              <DataTable
                caption="Test executions"
                hideCaption
                rows={filteredExecutions}
                rowKey={(row) => row.id}
                rowLabel={(row) => `${row.workspace} ${row.caseName}`}
                columns={EXECUTION_COLUMNS}
                filters={filters}
                totalCount={executions.length}
                keyboardNavigation
                exportFilename={`test-engine-run-${String(run.pipelineNumber)}-executions`}
                searchText={(row) =>
                  `${row.workspace} ${row.suiteName} ${row.caseName} ${row.runner}`
                }
                searchPlaceholder="Filter executions…"
                renderExpanded={(row) => (
                  <div className="te-expanded-detail">
                    <div className="te-subtle te-mono">
                      {row.filePath ?? row.suiteName}
                      {row.failureKind === null ? "" : ` · ${row.failureKind}`}
                    </div>
                    {row.failureMessage === null ? (
                      <span className="te-subtle">No failure output.</span>
                    ) : (
                      <CodeBlock
                        code={row.failureMessage}
                        label={`Failure output for ${row.caseName}`}
                        wrap
                      />
                    )}
                  </div>
                )}
              />
            </TestCaseContextMenu>
          )}
        </Section>
      </main>
    </>
  );
}
