import { useCallback, useMemo, useRef, useState } from "react";
import type { ShortcutRegistry, ThemeStore } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery } from "@tanstack/react-query";
import { fetchCatalogSummary } from "./api.ts";
import { CatalogWorkspace } from "./catalog-workspace.tsx";
import {
  DEFAULT_CHART_SORT,
  catalogSearchFor,
  chartsDocumentTitle,
  expandedNamesOf,
  filterCharts,
  nextChartSort,
  sortCharts,
  type CatalogFilter,
  type CatalogSearch,
  type ChartSort,
  type ChartSortKey,
  type ChartSummaryItem,
} from "./model.ts";
import {
  createChartsShortcutRegistry,
  registerChartsShortcuts,
} from "./shortcuts.ts";

function nextActiveChart(
  list: readonly ChartSummaryItem[],
  current: string | null,
  delta: 1 | -1,
): string | null {
  if (list.length === 0) return null;
  const index =
    current === null ? -1 : list.findIndex((item) => item.name === current);
  const nextIndex =
    index === -1
      ? delta > 0
        ? 0
        : list.length - 1
      : Math.max(0, Math.min(list.length - 1, index + delta));
  return list[nextIndex]?.name ?? null;
}

type ShortcutRuntime = {
  readonly shownCharts: readonly ChartSummaryItem[];
  readonly activeChartName: string | null;
  readonly handleFilterChange: (next: CatalogFilter) => void;
  readonly handleInspectChart: (name: string) => void;
  readonly handleToggleExpand: (name: string) => void;
  readonly handleRefresh: () => void;
};

function bindCatalogShortcuts(
  shortcuts: ShortcutRegistry,
  deps: {
    readonly runtime: ShortcutRuntime;
    readonly searchInputRef: React.RefObject<HTMLInputElement | null>;
    readonly setActiveChartName: React.Dispatch<
      React.SetStateAction<string | null>
    >;
    readonly setShortcutsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  },
): () => void {
  const { runtime, searchInputRef, setActiveChartName, setShortcutsOpen } =
    deps;
  return registerChartsShortcuts(shortcuts, {
    onFilterChange: (next) => {
      runtime.handleFilterChange(next);
    },
    onFocusSearch: () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    },
    onMoveSelection: (delta) => {
      const target = nextActiveChart(
        runtime.shownCharts,
        runtime.activeChartName,
        delta,
      );
      if (target !== null) setActiveChartName(target);
    },
    onInspectSelected: () => {
      if (runtime.activeChartName === null) return false;
      runtime.handleInspectChart(runtime.activeChartName);
      return true;
    },
    onToggleExpandSelected: () => {
      if (runtime.activeChartName === null) return false;
      runtime.handleToggleExpand(runtime.activeChartName);
      return true;
    },
    onRefresh: () => {
      runtime.handleRefresh();
    },
    onOpenShortcuts: () => {
      setShortcutsOpen(true);
    },
  });
}

/**
 * The catalog page. The route hands it the validated search and writes the
 * next search back (replacing the history entry, as typing a filter should).
 */
export function App({
  theme,
  search,
  onSearchChange,
}: {
  readonly theme: ThemeStore;
  readonly search: CatalogSearch;
  readonly onSearchChange: (next: CatalogSearch) => void;
}): React.JSX.Element {
  const fixture = search.fixture ?? null;
  const filter: CatalogFilter = search.kind ?? "all";
  const selectedChartName = search.chart ?? null;

  const catalog = useQuery({
    queryKey: ["chart-catalog", fixture],
    queryFn: ({ signal }) => fetchCatalogSummary(fixture, signal),
    retry: false,
    networkMode: fixture === null ? "online" : "always",
    staleTime: fixture === null ? 30_000 : Infinity,
  });

  // The field keeps its own text so typing never waits on a navigation.
  const [query, setQuery] = useState(search.q ?? "");
  const [expandedNames, setExpandedNames] = useState<ReadonlySet<string>>(() =>
    expandedNamesOf(search.expand),
  );
  const [sort, setSort] = useState<ChartSort>(DEFAULT_CHART_SORT);
  const [activeChartName, setActiveChartName] = useState<string | null>(null);
  const [selectedReleaseVersion, setSelectedReleaseVersion] = useState<
    string | undefined
  >(undefined);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcuts] = useState(createChartsShortcutRegistry);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const shownCharts = useMemo(
    () =>
      sortCharts(filterCharts(catalog.data?.charts ?? [], filter, query), sort),
    [catalog.data, filter, query, sort],
  );

  const updateSearch = useCallback(
    (next: {
      query?: string;
      filter?: CatalogFilter;
      chart?: string | null;
    }): void => {
      onSearchChange(
        catalogSearchFor({
          query: next.query ?? query,
          filter: next.filter ?? filter,
          fixture,
          chart: next.chart === undefined ? selectedChartName : next.chart,
        }),
      );
    },
    [filter, fixture, onSearchChange, query, selectedChartName],
  );

  const handleQueryChange = useCallback(
    (next: string): void => {
      setQuery(next);
      updateSearch({ query: next });
    },
    [updateSearch],
  );

  const handleFilterChange = useCallback(
    (next: CatalogFilter): void => {
      updateSearch({ filter: next });
    },
    [updateSearch],
  );

  const handleClearFilters = useCallback((): void => {
    setQuery("");
    updateSearch({ query: "", filter: "all" });
  }, [updateSearch]);

  const handleSortChange = useCallback((key: ChartSortKey): void => {
    setSort((prev) => nextChartSort(prev, key));
  }, []);

  const handleToggleExpand = useCallback((name: string): void => {
    setExpandedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }, []);

  const handleExpandAllToggle = useCallback((): void => {
    setExpandedNames((prev) => {
      const allOpen =
        shownCharts.length > 0 &&
        shownCharts.every((chart) => prev.has(chart.name));
      return allOpen
        ? new Set()
        : new Set(shownCharts.map((chart) => chart.name));
    });
  }, [shownCharts]);

  const handleInspectChart = useCallback(
    (name: string, version?: string): void => {
      setActiveChartName(name);
      setSelectedReleaseVersion(version);
      updateSearch({ chart: name });
    },
    [updateSearch],
  );

  const handleCloseChart = useCallback((): void => {
    setSelectedReleaseVersion(undefined);
    updateSearch({ chart: null });
  }, [updateSearch]);

  const handleStepChart = useCallback(
    (delta: -1 | 1): void => {
      if (selectedChartName === null) return;
      const index = shownCharts.findIndex(
        (item) => item.name === selectedChartName,
      );
      const next = index === -1 ? undefined : shownCharts[index + delta];
      if (next !== undefined) handleInspectChart(next.name);
    },
    [handleInspectChart, selectedChartName, shownCharts],
  );

  const handleRefresh = useCallback((): void => {
    void catalog.refetch();
  }, [catalog]);

  // React 19 ref cleanup callback registers per-shell shortcuts without useEffect.
  const shortcutsRef = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node === null) return;
      return bindCatalogShortcuts(shortcuts, {
        runtime: {
          shownCharts,
          activeChartName,
          handleFilterChange,
          handleInspectChart,
          handleToggleExpand,
          handleRefresh,
        },
        searchInputRef,
        setActiveChartName,
        setShortcutsOpen,
      });
    },
    [
      activeChartName,
      handleFilterChange,
      handleInspectChart,
      handleRefresh,
      handleToggleExpand,
      shortcuts,
      shownCharts,
    ],
  );

  const pageTitle = chartsDocumentTitle(filter, selectedChartName);
  const titleRef = useCallback(
    (node: HTMLSpanElement | null) => {
      if (node !== null && typeof document !== "undefined") {
        document.title = pageTitle;
      }
    },
    [pageTitle],
  );

  return (
    <>
      <span ref={shortcutsRef} hidden />
      <span ref={titleRef} hidden />
      <CatalogWorkspace
        catalog={Loaded.fromQuery(catalog)}
        query={query}
        filter={filter}
        expandedNames={expandedNames}
        activeChartName={activeChartName}
        selectedChartName={selectedChartName}
        selectedReleaseVersion={selectedReleaseVersion}
        sort={sort}
        isFetching={catalog.isFetching}
        theme={theme}
        searchInputRef={searchInputRef}
        shortcutRegistry={shortcuts}
        shortcutsOpen={shortcutsOpen}
        onShortcutsOpenChange={setShortcutsOpen}
        onQueryChange={handleQueryChange}
        onFilterChange={handleFilterChange}
        onSortChange={handleSortChange}
        onToggleExpand={handleToggleExpand}
        onExpandAllToggle={handleExpandAllToggle}
        onInspectChart={handleInspectChart}
        onCloseChart={handleCloseChart}
        onStepChart={handleStepChart}
        onClearFilters={handleClearFilters}
        onRetry={handleRefresh}
      />
    </>
  );
}
