import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Chip,
  DataTable,
  FigureStrip,
  HeaderBar,
  Meter,
  Section,
  Sparkline,
  State,
  Tabs,
  formatCount,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  branchCommitColumn,
  pipelineLinkColumn,
  relativeTimeColumn,
  workspaceCoverageColumns,
  workspaceFormatColumns,
} from "@shepherdjerred/test-engine/client/columns.tsx";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  COVERAGE_SCOPE_LABELS,
  WindowTabs,
  coverageSeverity,
  formatDeltaPct,
  formatPct,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import {
  QueryPanel,
  countFor,
  figuresFor,
  type QueryState,
} from "@shepherdjerred/test-engine/client/query-state.tsx";
import type {
  CoverageScope,
  CoverageScopeSummary,
  CoverageTrendPoint,
  OverviewSummary,
  WindowDays,
  WorkspaceCoverageComparisonRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import { CoverageSummaryStrip } from "./coverage-summary-strip.tsx";

export type CoverageTab = CoverageScope | "compare";

const SCOPE_TAB_OPTIONS: readonly {
  readonly value: CoverageTab;
  readonly label: string;
}[] = [
  { value: "unit", label: "Unit" },
  { value: "browser", label: "Browser" },
  { value: "extended", label: "Extended" },
  { value: "compare", label: "Compare all 3" },
];

function parseCoverageTab(raw: string): CoverageTab {
  if (raw === "browser" || raw === "extended" || raw === "compare") {
    return raw;
  }
  return "unit";
}

const WORKSPACE_COLUMNS = workspaceCoverageColumns({
  includeUpdated: true,
  showLineCounts: true,
});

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

function scopeSummaryFigure(
  label: string,
  item: CoverageScopeSummary | undefined,
) {
  const pct = item?.latestLinePct ?? null;
  const wsCount = item?.workspaceCount ?? 0;
  return {
    label,
    value: formatPct(pct),
    hint:
      formatDeltaPct(item?.deltaLinePct ?? null) ??
      `${String(wsCount)} ${wsCount === 1 ? "workspace" : "workspaces"}`,
    severity: coverageSeverity(pct),
  };
}

function CompareAllScopesView({
  windowDays,
  summary,
}: {
  readonly windowDays: WindowDays;
  readonly summary: QueryState<OverviewSummary>;
}): React.JSX.Element {
  const trpc = useTRPC();
  const comparison = useQuery(
    trpc.coverage.comparison.queryOptions({ windowDays }),
  );
  const rows = comparison.data ?? [];
  const scopes = summary.data?.coverageByScope ?? [];
  const unit = scopes.find((item) => item.scope === "unit");
  const browser = scopes.find((item) => item.scope === "browser");
  const extended = scopes.find((item) => item.scope === "extended");

  return (
    <>
      <FigureStrip
        label="3-scope nightly coverage summary"
        figures={[
          ...figuresFor(summary, [
            scopeSummaryFigure("Unit scope", unit),
            scopeSummaryFigure("Browser scope", browser),
            scopeSummaryFigure("Extended scope", extended),
          ]),
          ...figuresFor(comparison, [
            {
              label: "Covered workspaces",
              value: formatCount(rows.length),
              hint: "Across all 3 scopes",
            },
          ]),
        ]}
      />

      <Section
        title="Side-by-side workspace coverage"
        count={countFor(comparison, rows.length)}
        actions={
          <span className="te-subtle">
            Nightly scopes remain isolated so trends never mix
          </span>
        }
      >
        <QueryPanel
          query={comparison}
          noun="comparison"
          loading="Loading 3-scope coverage comparison…"
        >
          {() =>
            rows.length === 0 ? (
              <State kind="empty">
                No workspace coverage snapshots recorded in the last{" "}
                {String(windowDays)} days.
              </State>
            ) : (
              <DataTable
                caption="Workspace coverage comparison across unit, browser, and extended scopes"
                hideCaption
                rows={rows}
                rowKey={(row) => `${row.workspace}:${row.format}`}
                columns={COMPARISON_COLUMNS}
                searchText={(row) => `${row.workspace} ${row.format}`}
                searchPlaceholder="Filter workspaces…"
                defaultSort={{ key: "unitLinePct", direction: "descending" }}
              />
            )
          }
        </QueryPanel>
      </Section>
    </>
  );
}

function SingleScopeCoverageView({
  windowDays,
  scope,
}: {
  readonly windowDays: WindowDays;
  readonly scope: CoverageScope;
}): React.JSX.Element {
  const trpc = useTRPC();
  const trends = useQuery(
    trpc.coverage.trends.queryOptions({ windowDays, scope }),
  );
  const workspaces = useQuery(
    trpc.coverage.byWorkspace.queryOptions({ windowDays, scope }),
  );

  const trendPoints = trends.data ?? [];
  const latest = trendPoints.at(-1);
  const wsRows = workspaces.data ?? [];
  const scopeLabel = COVERAGE_SCOPE_LABELS[scope];

  return (
    <>
      <CoverageSummaryStrip
        scopeLabel={scopeLabel}
        trends={trends}
        workspaces={workspaces}
      />

      <Section
        title={`${scopeLabel} coverage by workspace`}
        count={countFor(workspaces, wsRows.length)}
      >
        <QueryPanel query={workspaces} noun="workspace coverage">
          {() =>
            wsRows.length === 0 ? (
              <State kind="empty">
                No {scopeLabel.toLowerCase()} workspace coverage recorded in the
                last {String(windowDays)} days.
              </State>
            ) : (
              <DataTable
                caption={`${scopeLabel} coverage by workspace`}
                hideCaption
                rows={wsRows}
                rowKey={(row) => `${row.workspace}:${row.format}`}
                columns={WORKSPACE_COLUMNS}
                searchText={(row) => `${row.workspace} ${row.format}`}
                searchPlaceholder="Filter workspaces…"
                defaultSort={{ key: "linePct", direction: "ascending" }}
              />
            )
          }
        </QueryPanel>
      </Section>

      <Section
        title={`${scopeLabel} coverage history`}
        count={countFor(trends, trendPoints.length)}
      >
        <QueryPanel query={trends} noun="coverage history">
          {() =>
            trendPoints.length === 0 ? (
              <State kind="empty">
                No {scopeLabel.toLowerCase()} coverage runs recorded in the last{" "}
                {String(windowDays)} days.
              </State>
            ) : (
              <>
                <div className="te-trend-bar">
                  <Sparkline
                    values={trendPoints.map((point) => point.linePct)}
                    width={280}
                    height={40}
                    severity={coverageSeverity(latest?.linePct ?? null)}
                    label={`${scopeLabel} line coverage over recent runs`}
                  />
                  <span className="te-subtle">
                    Showing {String(trendPoints.length)}{" "}
                    {scopeLabel.toLowerCase()} runs in ascending time order
                  </span>
                </div>
                <DataTable
                  caption={`${scopeLabel} coverage trend history`}
                  hideCaption
                  rows={[...trendPoints].reverse()}
                  rowKey={(row) => row.runId}
                  columns={TREND_COLUMNS}
                />
              </>
            )
          }
        </QueryPanel>
      </Section>
    </>
  );
}

export function CoveragePage(): React.JSX.Element {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const search = useSearch({ from: "/coverage" });
  const windowDays: WindowDays = search.window;
  const activeScope: CoverageTab = search.scope;

  const summary = useQuery(trpc.overview.summary.queryOptions({ windowDays }));

  const setWindow = (next: WindowDays): void => {
    void navigate({
      to: "/coverage",
      search: { window: next, scope: activeScope },
    });
  };

  const setScope = (next: string): void => {
    void navigate({
      to: "/coverage",
      search: { window: windowDays, scope: parseCoverageTab(next) },
    });
  };

  return (
    <>
      <HeaderBar
        title="Coverage"
        meta={`Last ${String(windowDays)} days`}
        tabs={<WindowTabs value={windowDays} onChange={setWindow} />}
      />
      <main id="main" className="te-stack">
        <div className="te-filter-strip">
          <Tabs
            label="Coverage scope"
            value={activeScope}
            onChange={setScope}
            options={SCOPE_TAB_OPTIONS}
          />
          <span className="te-subtle">
            Nightly 02:00 PT snapshots · Zero PR/main instrumentation overhead
          </span>
        </div>

        {activeScope === "compare" ? (
          <CompareAllScopesView windowDays={windowDays} summary={summary} />
        ) : (
          <SingleScopeCoverageView
            windowDays={windowDays}
            scope={activeScope}
          />
        )}
      </main>
    </>
  );
}
