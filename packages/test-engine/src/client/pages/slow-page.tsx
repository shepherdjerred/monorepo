import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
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
  relativeTimeColumn,
  runnerColumn,
  testCaseColumn,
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
  formatMs,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import {
  countFor,
  figuresFor,
} from "@shepherdjerred/test-engine/client/query-state.tsx";
import type {
  SlowestTestRow,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const COLUMNS: readonly DataTableColumn<SlowestTestRow>[] = [
  testCaseColumn(),
  runnerColumn(),
  {
    key: "p50",
    header: "p50",
    align: "right",
    sortValue: (row) => row.p50DurationMs,
    render: (row) => (
      <span className="te-mono">{formatMs(row.p50DurationMs)}</span>
    ),
  },
  {
    key: "p95",
    header: "p95",
    align: "right",
    sortValue: (row) => row.p95DurationMs,
    render: (row) => (
      <span className="te-mono">{formatMs(row.p95DurationMs)}</span>
    ),
  },
  {
    key: "max",
    header: "Max",
    align: "right",
    sortValue: (row) => row.maxDurationMs,
    render: (row) => (
      <span className="te-mono">{formatMs(row.maxDurationMs)}</span>
    ),
  },
  {
    key: "executions",
    header: "Runs",
    align: "right",
    sortValue: (row) => row.executions,
    render: (row) => <span className="te-mono">{row.executions}</span>,
  },
  relativeTimeColumn("lastSeenAt", "Last seen", (row) => row.lastSeenAt),
];

export function SlowPage(): React.JSX.Element {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const search = useSearch({ from: "/slow" });
  const windowDays: WindowDays = search.window;

  const slowest = Loaded.fromQuery(
    useQuery(
      trpc.tests.slowest.queryOptions(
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

  const rows: readonly SlowestTestRow[] = Loaded.getOrElse(slowest, []);
  const maxP95 = rows.reduce((max, row) => Math.max(max, row.p95DurationMs), 0);
  const avgP50 =
    rows.length === 0
      ? null
      : Math.round(
          rows.reduce((acc, row) => acc + row.p50DurationMs, 0) / rows.length,
        );

  const runnerFilter = buildRunnerFilter(search.runner, (runner) => {
    void navigate({
      to: "/slow",
      search: { window: windowDays, workspace: search.workspace, runner },
    });
  });

  const emptyMessage = `No test executions matched the current filters in the last ${String(windowDays)} days.`;

  return (
    <>
      <HeaderBar
        title="Slowest Tests"
        meta={`Last ${String(windowDays)} days`}
        tabs={
          <WindowTabs
            value={windowDays}
            onChange={(next) => {
              void navigate({
                to: "/slow",
                search: { ...search, window: next },
              });
            }}
          />
        }
      />
      <main id="main" className="te-stack">
        <FigureStrip
          label="Test duration summary"
          figures={figuresFor(slowest, [
            {
              label: "Tracked cases",
              value: formatCount(rows.length),
            },
            {
              label: "Slowest p95",
              value: rows.length === 0 ? "—" : formatMs(maxP95),
              severity: maxP95 >= 10_000 ? "warning" : "ok",
            },
            {
              label: "Mean p50",
              value: formatMs(avgP50),
            },
          ])}
        />

        <Section
          title="Duration percentiles"
          count={countFor(slowest, rows.length)}
        >
          <TableQueryNotices
            value={slowest}
            noun="slowest tests"
            empty={emptyMessage}
            rowCount={rows.length}
          />
          <TestCaseContextMenu rows={rows} getKey={(row) => row.testCaseId}>
            <DataTable
              caption="Slowest tests"
              hideCaption
              emptyMessage={emptyTableMessage(
                slowest,
                "slowest tests",
                emptyMessage,
              )}
              rows={rows}
              rowKey={(row) => row.testCaseId}
              columns={COLUMNS}
              filters={[runnerFilter]}
              keyboardNavigation
              exportFilename="test-engine-slowest-tests"
              searchText={(row) =>
                `${row.workspace} ${row.suiteName} ${row.caseName} ${row.runner}`
              }
              searchPlaceholder="Filter by workspace, suite, or test…"
              defaultSort={{ key: "p95", direction: "descending" }}
            />
          </TestCaseContextMenu>
        </Section>
      </main>
    </>
  );
}
