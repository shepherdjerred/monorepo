import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  DataTable,
  FigureStrip,
  HeaderBar,
  Section,
  Sparkline,
  State,
  Tabs,
  formatCount,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { workspaceCoverageColumns } from "@shepherdjerred/test-engine/client/columns.tsx";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  COVERAGE_SCOPE_LABELS,
  LoadedRegion,
  WindowTabs,
  coverageSeverity,
  formatDeltaPct,
  formatPct,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  CoverageScope,
  CoverageScopeSummary,
  CoverageTrendPoint,
  WindowDays,
  WorkspaceCoverageComparisonRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import { COVERAGE_COLUMNS } from "./coverage-columns.tsx";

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
  return raw === "browser" || raw === "extended" || raw === "compare"
    ? raw
    : "unit";
}

const WORKSPACE_COLUMNS = workspaceCoverageColumns({
  includeUpdated: true,
  showLineCounts: true,
});

function CoverageSummaryStrip({
  scopeLabel,
  latest,
  workspaceCount,
  snapshotCount,
}: {
  readonly scopeLabel: string;
  readonly latest: CoverageTrendPoint | undefined;
  readonly workspaceCount: number;
  readonly snapshotCount: number;
}): React.JSX.Element {
  return (
    <FigureStrip
      label={`${scopeLabel} coverage summary`}
      figures={[
        {
          label: `${scopeLabel} lines`,
          value: formatPct(latest?.linePct ?? null),
          hint:
            latest === undefined
              ? "No runs"
              : `${formatCount(latest.linesCovered)} / ${formatCount(latest.linesTotal)}`,
          severity: coverageSeverity(latest?.linePct ?? null),
        },
        {
          label: "Functions",
          value: formatPct(latest?.functionPct ?? null),
          hint:
            latest === undefined
              ? undefined
              : `${formatCount(latest.functionsCovered)} / ${formatCount(latest.functionsTotal)}`,
          severity: coverageSeverity(latest?.functionPct ?? null),
        },
        {
          label: "Branches",
          value: formatPct(latest?.branchPct ?? null),
          hint:
            latest === undefined
              ? undefined
              : `${formatCount(latest.branchesCovered)} / ${formatCount(latest.branchesTotal)}`,
          severity: coverageSeverity(latest?.branchPct ?? null),
        },
        {
          label: "Workspaces",
          value: formatCount(workspaceCount),
          hint: `${String(snapshotCount)} snapshots`,
        },
      ]}
    />
  );
}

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
  scopes,
}: {
  readonly windowDays: WindowDays;
  readonly scopes: readonly CoverageScopeSummary[];
}): React.JSX.Element {
  const trpc = useTRPC();
  const comparison = Loaded.fromQuery(
    useQuery(trpc.coverage.comparison.queryOptions({ windowDays })),
  );
  const rows: readonly WorkspaceCoverageComparisonRow[] = Loaded.getOrElse(
    comparison,
    [],
  );
  const unit = scopes.find((item) => item.scope === "unit");
  const browser = scopes.find((item) => item.scope === "browser");
  const extended = scopes.find((item) => item.scope === "extended");

  return (
    <>
      <FigureStrip
        label="3-scope nightly coverage summary"
        figures={[
          scopeSummaryFigure("Unit scope", unit),
          scopeSummaryFigure("Browser scope", browser),
          scopeSummaryFigure("Extended scope", extended),
          {
            label: "Covered workspaces",
            value: formatCount(rows.length),
            hint: "Across all 3 scopes",
          },
        ]}
      />

      <Section
        title="Side-by-side workspace coverage"
        count={rows.length}
        actions={
          <span className="te-subtle">
            Nightly scopes remain isolated so trends never mix
          </span>
        }
      >
        <LoadedRegion
          value={comparison}
          loading="Loading 3-scope coverage comparison…"
          errorLabel="comparison"
        >
          {(data) =>
            data.length === 0 ? (
              <State kind="empty">
                No workspace coverage snapshots recorded in the last{" "}
                {String(windowDays)} days.
              </State>
            ) : (
              <DataTable
                caption="Workspace coverage comparison across unit, browser, and extended scopes"
                hideCaption
                rows={data}
                rowKey={(row) => `${row.workspace}:${row.format}`}
                columns={COVERAGE_COLUMNS.comparison}
                keyboardNavigation
                exportFilename="test-engine-coverage-comparison"
                searchText={(row) => `${row.workspace} ${row.format}`}
                searchPlaceholder="Filter workspaces…"
                defaultSort={{ key: "unitLinePct", direction: "descending" }}
              />
            )
          }
        </LoadedRegion>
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
  const trends = Loaded.fromQuery(
    useQuery(trpc.coverage.trends.queryOptions({ windowDays, scope })),
  );
  const workspaces = Loaded.fromQuery(
    useQuery(trpc.coverage.byWorkspace.queryOptions({ windowDays, scope })),
  );
  const trendPoints: readonly CoverageTrendPoint[] = Loaded.getOrElse(
    trends,
    [],
  );
  const latest = trendPoints.at(-1);
  const wsRows = Loaded.getOrElse(workspaces, []);
  const scopeLabel = COVERAGE_SCOPE_LABELS[scope];

  return (
    <>
      <CoverageSummaryStrip
        scopeLabel={scopeLabel}
        latest={latest}
        workspaceCount={wsRows.length}
        snapshotCount={trendPoints.length}
      />

      <Section
        title={`${scopeLabel} coverage by workspace`}
        count={wsRows.length}
      >
        <LoadedRegion
          value={workspaces}
          loading="Loading workspace coverage…"
          errorLabel="workspace coverage"
        >
          {(data) =>
            data.length === 0 ? (
              <State kind="empty">
                No {scopeLabel.toLowerCase()} workspace coverage recorded in the
                last {String(windowDays)} days.
              </State>
            ) : (
              <DataTable
                caption={`${scopeLabel} coverage by workspace`}
                hideCaption
                rows={data}
                rowKey={(row) => `${row.workspace}:${row.format}`}
                columns={WORKSPACE_COLUMNS}
                keyboardNavigation
                exportFilename={`test-engine-coverage-${scope}-workspaces`}
                searchText={(row) => `${row.workspace} ${row.format}`}
                searchPlaceholder="Filter workspaces…"
                defaultSort={{ key: "linePct", direction: "ascending" }}
              />
            )
          }
        </LoadedRegion>
      </Section>

      <Section
        title={`${scopeLabel} coverage history`}
        count={trendPoints.length}
      >
        <LoadedRegion
          value={trends}
          loading="Loading coverage history…"
          errorLabel="coverage history"
        >
          {(data) =>
            data.length === 0 ? (
              <State kind="empty">
                No {scopeLabel.toLowerCase()} coverage runs recorded in the last{" "}
                {String(windowDays)} days.
              </State>
            ) : (
              <>
                <div className="te-trend-bar">
                  <Sparkline
                    values={data.map((point) => point.linePct)}
                    width={280}
                    height={40}
                    severity={coverageSeverity(latest?.linePct ?? null)}
                    label={`${scopeLabel} line coverage over recent runs`}
                  />
                  <span className="te-subtle">
                    Showing {String(data.length)} {scopeLabel.toLowerCase()}{" "}
                    runs in ascending time order
                  </span>
                </div>
                <DataTable
                  caption={`${scopeLabel} coverage trend history`}
                  hideCaption
                  rows={[...data].reverse()}
                  rowKey={(row) => row.runId}
                  columns={COVERAGE_COLUMNS.trend}
                  keyboardNavigation
                  exportFilename={`test-engine-coverage-${scope}-history`}
                />
              </>
            )
          }
        </LoadedRegion>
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
          <CompareAllScopesView
            windowDays={windowDays}
            scopes={summary.data?.coverageByScope ?? []}
          />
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
