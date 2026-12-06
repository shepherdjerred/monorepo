import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  DataTable,
  FigureStrip,
  HeaderBar,
  Section,
  State,
  formatCount,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  buildRunnerFilter,
  relativeTimeColumn,
  runnerColumn,
  testCaseColumn,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  WindowTabs,
  formatMs,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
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

  const slowest = useQuery(
    trpc.tests.slowest.queryOptions({
      windowDays,
      workspace: search.workspace,
      runner: search.runner,
      limit: 100,
    }),
  );

  const rows = slowest.data ?? [];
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
          figures={[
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
          ]}
        />

        <Section title="Duration percentiles" count={rows.length}>
          {slowest.isPending ? (
            <State kind="loading">Loading slowest tests…</State>
          ) : slowest.isError ? (
            <State kind="error">
              Failed to load slowest tests: {slowest.error.message}
            </State>
          ) : rows.length === 0 ? (
            <State kind="empty">
              No test executions recorded in the last {String(windowDays)} days.
            </State>
          ) : (
            <DataTable
              caption="Slowest tests"
              hideCaption
              rows={rows}
              rowKey={(row) => row.testCaseId}
              columns={COLUMNS}
              filters={[runnerFilter]}
              searchText={(row) =>
                `${row.workspace} ${row.suiteName} ${row.caseName} ${row.runner}`
              }
              searchPlaceholder="Filter by workspace, suite, or test…"
              defaultSort={{ key: "p95", direction: "descending" }}
            />
          )}
        </Section>
      </main>
    </>
  );
}
