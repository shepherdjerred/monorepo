import { useMemo } from "react";
import {
  Banner,
  Button,
  FigureStrip,
  Meter,
  SearchField,
  State,
  describeCount,
  type ShortcutRegistry,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { ChartDetailSheet } from "./chart-detail-sheet.tsx";
import { ChartsTable } from "./charts-table.tsx";
import {
  DEFAULT_CHART_SORT,
  buildCatalogFigures,
  computeCatalogCounts,
  filterCharts,
  quotaMeterState,
  sortCharts,
  type CatalogFilter,
  type CatalogSummary,
  type ChartSort,
  type ChartSortKey,
  type ChartSummaryItem,
} from "./model.ts";
import { ChartsHeader, ChartsShell } from "./shell.tsx";

const noop = (): void => {
  // Default no-op callback when optional interactive handlers are omitted.
};

function CatalogToolbar({
  summary,
  shownCount,
  totalCount,
  query,
  hasActiveFilters,
  allExpanded,
  searchInputRef,
  onQueryChange,
  onClearFilters,
  onExpandAllToggle,
}: {
  readonly summary: CatalogSummary | null;
  readonly shownCount: number;
  readonly totalCount: number;
  readonly query: string;
  readonly hasActiveFilters: boolean;
  readonly allExpanded: boolean;
  readonly searchInputRef?: React.RefObject<HTMLInputElement | null>;
  readonly onQueryChange: (next: string) => void;
  readonly onClearFilters?: (() => void) | undefined;
  readonly onExpandAllToggle?: (() => void) | undefined;
}): React.JSX.Element {
  const quota =
    summary === null
      ? null
      : quotaMeterState(summary.totalBytes, summary.quotaBytes);

  return (
    <div className="ui-toolbar ui-filterbar">
      <SearchField
        ref={searchInputRef}
        label="Filter charts"
        name="q"
        value={query}
        placeholder="Chart, version or digest (/)"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        enterKeyHint="search"
        onChange={(event) => {
          onQueryChange(event.target.value);
        }}
      />

      {hasActiveFilters && onClearFilters !== undefined ? (
        <Button onClick={onClearFilters}>Clear filters</Button>
      ) : null}

      {summary === null ? null : (
        <span className="ui-filterbar-count" role="status">
          {describeCount(shownCount, totalCount, {
            one: "chart",
            other: "charts",
          })}
        </span>
      )}

      {summary === null ? null : (
        <div className="ui-toolbar-end ch-toolbar-end">
          {onExpandAllToggle !== undefined && shownCount > 0 ? (
            <Button onClick={onExpandAllToggle}>
              {allExpanded ? "Collapse all" : "Expand all"}
            </Button>
          ) : null}
          {quota === null ? null : (
            <div className="ch-quota">
              <span className="ui-muted">Quota</span>
              <Meter
                value={summary.totalBytes}
                max={summary.quotaBytes}
                severity={quota.severity}
                label="Chart storage quota"
                text={quota.percentText}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CatalogBody({
  totalCount,
  shown,
  query,
  expandedNames,
  activeChartName,
  sort,
  onSortChange,
  onToggleExpand,
  onInspectChart,
  onClearFilters,
}: {
  readonly totalCount: number;
  readonly shown: readonly ChartSummaryItem[];
  readonly query: string;
  readonly expandedNames: ReadonlySet<string>;
  readonly activeChartName?: string | null | undefined;
  readonly sort: ChartSort;
  readonly onSortChange: (key: ChartSortKey) => void;
  readonly onToggleExpand: (name: string) => void;
  readonly onInspectChart: (name: string, version?: string) => void;
  readonly onClearFilters?: (() => void) | undefined;
}): React.JSX.Element {
  if (totalCount === 0) {
    return (
      <State kind="empty">
        No Helm charts have been published to this repository yet.
      </State>
    );
  }
  if (shown.length === 0) {
    const trimmed = query.trim();
    return (
      <State
        kind="empty"
        action={
          onClearFilters === undefined ? undefined : (
            <Button onClick={onClearFilters}>Clear filters</Button>
          )
        }
      >
        No charts match the active filter
        {trimmed === "" ? "." : ` “${trimmed}”.`}
      </State>
    );
  }
  return (
    <ChartsTable
      charts={shown}
      expandedNames={expandedNames}
      activeChartName={activeChartName}
      sort={sort}
      onSortChange={onSortChange}
      onToggleExpand={onToggleExpand}
      onInspectChart={onInspectChart}
    />
  );
}

function CatalogNotice({
  error,
  stale = false,
  onRetry,
}: {
  error: unknown;
  stale?: boolean;
  onRetry: () => void;
}) {
  const retry = <Button onClick={onRetry}>Retry</Button>;
  return stale ? (
    <Banner severity="warning" role="status" actions={retry}>
      Showing the last known catalog. Refresh failed: {Loaded.messageOf(error)}
    </Banner>
  ) : (
    <State kind="error" action={retry}>
      Unable to load chart catalog: {Loaded.messageOf(error)}
    </State>
  );
}

function resolveSheetState(
  selectedChartName: string | null | undefined,
  shown: readonly ChartSummaryItem[],
  allCharts: readonly ChartSummaryItem[],
  onStepChart: ((delta: -1 | 1) => void) | undefined,
): {
  readonly chart: ChartSummaryItem | null;
  readonly onStepPrev: (() => void) | undefined;
  readonly onStepNext: (() => void) | undefined;
  readonly positionLabel: string | undefined;
} {
  if (selectedChartName === undefined || selectedChartName === null) {
    return {
      chart: null,
      onStepPrev: undefined,
      onStepNext: undefined,
      positionLabel: undefined,
    };
  }
  const index = shown.findIndex((item) => item.name === selectedChartName);
  const chart =
    shown[index] ??
    allCharts.find((item) => item.name === selectedChartName) ??
    null;
  const onStepPrev =
    onStepChart !== undefined && index > 0
      ? (): void => {
          onStepChart(-1);
        }
      : undefined;
  const onStepNext =
    onStepChart !== undefined && index !== -1 && index < shown.length - 1
      ? (): void => {
          onStepChart(1);
        }
      : undefined;
  const positionLabel =
    index === -1 ? undefined : `${String(index + 1)} / ${String(shown.length)}`;
  return { chart, onStepPrev, onStepNext, positionLabel };
}

export type CatalogWorkspaceProps = {
  readonly catalog: Loaded<CatalogSummary>;
  readonly query: string;
  readonly filter: CatalogFilter;
  readonly expandedNames: ReadonlySet<string>;
  readonly activeChartName?: string | null | undefined;
  readonly selectedChartName?: string | null | undefined;
  readonly selectedReleaseVersion?: string | undefined;
  readonly sort?: ChartSort;
  readonly isFetching?: boolean;
  readonly theme: ThemeStore;
  readonly searchInputRef?: React.RefObject<HTMLInputElement | null>;
  readonly shortcutRegistry?: ShortcutRegistry | undefined;
  readonly shortcutsOpen?: boolean;
  readonly onShortcutsOpenChange?: ((open: boolean) => void) | undefined;
  readonly onQueryChange: (next: string) => void;
  readonly onFilterChange: (next: CatalogFilter) => void;
  readonly onSortChange?: ((key: ChartSortKey) => void) | undefined;
  readonly onToggleExpand: (name: string) => void;
  readonly onExpandAllToggle?: (() => void) | undefined;
  readonly onInspectChart?:
    | ((name: string, version?: string) => void)
    | undefined;
  readonly onCloseChart?: (() => void) | undefined;
  readonly onStepChart?: ((delta: -1 | 1) => void) | undefined;
  readonly onClearFilters?: (() => void) | undefined;
  readonly onRetry: () => void;
};

export function CatalogWorkspace({
  catalog,
  query,
  filter,
  expandedNames,
  activeChartName,
  selectedChartName,
  selectedReleaseVersion,
  sort = DEFAULT_CHART_SORT,
  isFetching = false,
  theme,
  searchInputRef,
  shortcutRegistry,
  shortcutsOpen = false,
  onShortcutsOpenChange,
  onQueryChange,
  onFilterChange,
  onSortChange,
  onToggleExpand,
  onExpandAllToggle,
  onInspectChart,
  onCloseChart,
  onStepChart,
  onClearFilters,
  onRetry,
}: CatalogWorkspaceProps): React.JSX.Element {
  const summary = Loaded.getOrElse(catalog, null);
  const charts = useMemo(() => summary?.charts ?? [], [summary]);
  const counts = useMemo(() => computeCatalogCounts(charts), [charts]);
  const shown = useMemo(
    () => sortCharts(filterCharts(charts, filter, query), sort),
    [charts, filter, query, sort],
  );
  const figures = useMemo(
    () => buildCatalogFigures(summary, counts),
    [counts, summary],
  );
  const sheet = resolveSheetState(
    selectedChartName,
    shown,
    charts,
    onStepChart,
  );
  const hasActiveFilters = query.trim() !== "" || filter !== "all";
  const allExpanded =
    shown.length > 0 && shown.every((chart) => expandedNames.has(chart.name));
  const openShortcuts =
    onShortcutsOpenChange === undefined
      ? undefined
      : (): void => {
          onShortcutsOpenChange(true);
        };

  return (
    <ChartsShell
      counts={counts}
      filter={filter}
      charts={charts}
      theme={theme}
      shortcutRegistry={shortcutRegistry}
      shortcutsOpen={shortcutsOpen}
      onShortcutsOpenChange={onShortcutsOpenChange}
      onFilterChange={onFilterChange}
      onInspectChart={onInspectChart}
    >
      <main id="main">
        <ChartsHeader
          catalogRevision={summary?.catalogRevision ?? null}
          isFetching={isFetching}
          onRefresh={onRetry}
          onOpenShortcuts={openShortcuts}
        />
        <FigureStrip figures={figures} label="Catalog summary" />

        <CatalogToolbar
          summary={summary}
          shownCount={shown.length}
          totalCount={charts.length}
          query={query}
          hasActiveFilters={hasActiveFilters}
          allExpanded={allExpanded}
          {...(searchInputRef === undefined ? {} : { searchInputRef })}
          onQueryChange={onQueryChange}
          onClearFilters={onClearFilters}
          onExpandAllToggle={onExpandAllToggle}
        />

        <LoadingBlock
          values={{ catalog }}
          fallback={<State kind="loading">Loading Helm chart catalog…</State>}
          renderError={([failure]) => (
            <CatalogNotice error={failure.error} onRetry={onRetry} />
          )}
        >
          {({ catalog: data }, { errors: [failure] }) => (
            <>
              {failure !== undefined && (
                <CatalogNotice error={failure.error} stale onRetry={onRetry} />
              )}
              <CatalogBody
                totalCount={data.charts.length}
                shown={shown}
                query={query}
                expandedNames={expandedNames}
                activeChartName={activeChartName}
                sort={sort}
                onSortChange={onSortChange ?? noop}
                onToggleExpand={onToggleExpand}
                onInspectChart={onInspectChart ?? noop}
                onClearFilters={onClearFilters}
              />
            </>
          )}
        </LoadingBlock>

        <ChartDetailSheet
          chart={sheet.chart}
          initialVersion={selectedReleaseVersion}
          onClose={onCloseChart ?? noop}
          onStepPrev={sheet.onStepPrev}
          onStepNext={sheet.onStepNext}
          positionLabel={sheet.positionLabel}
        />
      </main>
    </ChartsShell>
  );
}
