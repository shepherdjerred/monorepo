import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  CodeBlock,
  DataTable,
  FigureStrip,
  HeaderBar,
  Section,
  formatCount,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import {
  buildRunnerFilter,
  flakyBaseColumns,
  relativeTimeColumn,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import { TestCaseContextMenu } from "@shepherdjerred/test-engine/client/row-context-menu.tsx";
import {
  CANCELLABLE,
  useTRPC,
} from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  WindowTabs,
  TableQueryNotices,
  emptyTableMessage,
  flakeSeverity,
  formatMs,
  formatPct,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import {
  countFor,
  figuresFor,
} from "@shepherdjerred/test-engine/client/query-state.tsx";
import type {
  FlakyTestRow,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const COLUMNS: readonly DataTableColumn<FlakyTestRow>[] = [
  ...flakyBaseColumns("Flakes"),
  {
    key: "avgDurationMs",
    header: "Avg duration",
    align: "right",
    sortValue: (row) => row.avgDurationMs,
    render: (row) => (
      <span className="te-mono">{formatMs(row.avgDurationMs)}</span>
    ),
  },
  relativeTimeColumn("lastSeenAt", "Last seen", (row) => row.lastSeenAt),
];

export function FlakesPage(): React.JSX.Element {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const search = useSearch({ from: "/flakes" });
  const windowDays: WindowDays = search.window;

  const flakes = Loaded.fromQuery(
    useQuery(
      trpc.flakes.list.queryOptions(
        {
          windowDays,
          workspace: search.workspace,
          runner: search.runner,
          limit: 100,
        },
        CANCELLABLE,
      ),
    ),
  );

  const rows: readonly FlakyTestRow[] = Loaded.getOrElse(flakes, []);
  const totalFlakes = rows.reduce((acc, row) => acc + row.flakyExecutions, 0);
  const highestRate = rows.reduce(
    (max, row) => Math.max(max, row.flakeRate),
    0,
  );

  const runnerFilter = buildRunnerFilter(search.runner, (runner) => {
    void navigate({
      to: "/flakes",
      search: { window: windowDays, workspace: search.workspace, runner },
    });
  });

  const emptyMessage = `No flaky tests matched the current filters in the last ${String(windowDays)} days.`;

  return (
    <>
      <HeaderBar
        title="Flaky Tests"
        meta={`Last ${String(windowDays)} days`}
        tabs={
          <WindowTabs
            value={windowDays}
            onChange={(next) => {
              void navigate({
                to: "/flakes",
                search: { ...search, window: next },
              });
            }}
          />
        }
      />
      <main id="main" className="te-stack">
        <FigureStrip
          label="Flaky test summary"
          figures={figuresFor(flakes, [
            {
              label: "Flaky test cases",
              value: formatCount(rows.length),
              severity: rows.length === 0 ? "ok" : "warning",
            },
            {
              label: "Flaky executions",
              value: formatCount(totalFlakes),
            },
            {
              label: "Highest flake rate",
              value: rows.length === 0 ? "—" : formatPct(highestRate),
              severity: rows.length === 0 ? "ok" : flakeSeverity(highestRate),
            },
          ])}
        />

        <Section
          title="Flaky test leaderboard"
          count={countFor(flakes, rows.length)}
        >
          <TableQueryNotices
            value={flakes}
            noun="flaky tests"
            empty={emptyMessage}
            rowCount={rows.length}
          />
          <TestCaseContextMenu rows={rows} getKey={(row) => row.testCaseId}>
            <DataTable
              caption="Flaky tests"
              hideCaption
              emptyMessage={emptyTableMessage(
                flakes,
                "flaky tests",
                emptyMessage,
              )}
              rows={rows}
              rowKey={(row) => row.testCaseId}
              rowLabel={(row) => `${row.workspace} ${row.caseName}`}
              columns={COLUMNS}
              filters={[runnerFilter]}
              keyboardNavigation
              exportFilename="test-engine-flaky-tests"
              searchText={(row) =>
                `${row.workspace} ${row.suiteName} ${row.caseName} ${row.runner}`
              }
              searchPlaceholder="Filter by workspace, suite, or test…"
              defaultSort={{ key: "flakeRate", direction: "descending" }}
              renderExpanded={(row) => (
                <div className="te-expanded-detail">
                  <div className="te-subtle te-mono">
                    {row.filePath ?? row.suiteName}
                    {row.latestFailureKind === null
                      ? ""
                      : ` · ${row.latestFailureKind}`}
                  </div>
                  {row.latestFailureMessage === null ? (
                    <span className="te-subtle">
                      Passed on retry with no failure message captured.
                    </span>
                  ) : (
                    <CodeBlock
                      code={row.latestFailureMessage}
                      label={`Latest failure for ${row.caseName}`}
                      wrap
                    />
                  )}
                </div>
              )}
            />
          </TestCaseContextMenu>
        </Section>
      </main>
    </>
  );
}
