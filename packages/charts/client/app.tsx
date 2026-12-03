import { useMemo, useRef, useState } from "react";
import {
  Banner,
  Button,
  FigureStrip,
  Meter,
  SearchField,
  State,
  describeCount,
  formatBytes,
  useSearchShortcut,
  type Figure,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { fetchCatalogSummary } from "./api.ts";
import { ChartsTable } from "./charts-table.tsx";
import {
  catalogSearchFor,
  computeCatalogCounts,
  expandedNamesOf,
  filterCharts,
  latestBuildSummary,
  quotaMeterState,
  type CatalogCounts,
  type CatalogFilter,
  type CatalogSearch,
  type CatalogSummary,
  type ChartSummaryItem,
} from "./model.ts";
import { ChartsHeader, ChartsShell } from "./shell.tsx";

function buildFigures(
  summary: CatalogSummary | null,
  counts: CatalogCounts,
): readonly Figure[] {
  if (summary === null) {
    return [
      { label: "Charts", value: "—" },
      { label: "Releases", value: "—" },
      { label: "Latest build", value: "—" },
      { label: "Storage", value: "—" },
    ];
  }
  const latestBuild = latestBuildSummary(summary.charts);
  const quota = quotaMeterState(summary.totalBytes, summary.quotaBytes);
  return [
    {
      label: "Charts",
      value: summary.chartCount,
      hint: `${String(counts["first-party"])} first-party · ${String(counts.upstream)} upstream`,
    },
    {
      label: "Releases",
      value: summary.releaseCount,
      hint: "immutable archives",
    },
    {
      label: "Latest build",
      value: latestBuild.version,
      ...(latestBuild.hint === undefined ? {} : { hint: latestBuild.hint }),
    },
    {
      label: "Storage",
      value: formatBytes(summary.totalBytes),
      hint: `of ${formatBytes(summary.quotaBytes)}`,
      severity: quota.severity,
    },
  ];
}

function CatalogBody({
  totalCount,
  shown,
  query,
  expandedNames,
  onToggleExpand,
}: {
  readonly totalCount: number;
  readonly shown: readonly ChartSummaryItem[];
  readonly query: string;
  readonly expandedNames: ReadonlySet<string>;
  readonly onToggleExpand: (name: string) => void;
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
      <State kind="empty">
        No charts match the active filter
        {trimmed === "" ? "." : ` “${trimmed}”.`}
      </State>
    );
  }
  return (
    <ChartsTable
      charts={shown}
      expandedNames={expandedNames}
      onToggleExpand={onToggleExpand}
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

export function CatalogWorkspace({
  catalog,
  query,
  filter,
  expandedNames,
  theme,
  searchInputRef,
  onQueryChange,
  onFilterChange,
  onToggleExpand,
  onRetry,
}: {
  readonly catalog: Loaded<CatalogSummary>;
  readonly query: string;
  readonly filter: CatalogFilter;
  readonly expandedNames: ReadonlySet<string>;
  readonly theme: ThemeStore;
  readonly searchInputRef?: React.RefObject<HTMLInputElement | null>;
  readonly onQueryChange: (next: string) => void;
  readonly onFilterChange: (next: CatalogFilter) => void;
  readonly onToggleExpand: (name: string) => void;
  readonly onRetry: () => void;
}): React.JSX.Element {
  const summary = Loaded.getOrElse(catalog, null);
  const charts = useMemo(() => summary?.charts ?? [], [summary]);
  const counts = useMemo(() => computeCatalogCounts(charts), [charts]);
  const shown = useMemo(
    () => filterCharts(charts, filter, query),
    [charts, filter, query],
  );
  const figures = useMemo(
    () => buildFigures(summary, counts),
    [counts, summary],
  );
  const quota =
    summary === null
      ? null
      : quotaMeterState(summary.totalBytes, summary.quotaBytes);

  return (
    <ChartsShell
      counts={counts}
      filter={filter}
      theme={theme}
      onFilterChange={onFilterChange}
    >
      <main id="main">
        <ChartsHeader catalogRevision={summary?.catalogRevision ?? null} />
        <FigureStrip figures={figures} label="Catalog summary" />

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

          {summary === null ? null : (
            <span className="ui-filterbar-count" role="status">
              {describeCount(shown.length, charts.length, {
                one: "chart",
                other: "charts",
              })}
            </span>
          )}

          {summary === null || quota === null ? null : (
            <div className="ui-toolbar-end ch-quota">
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
                onToggleExpand={onToggleExpand}
              />
            </>
          )}
        </LoadingBlock>
      </main>
    </ChartsShell>
  );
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

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useSearchShortcut(searchInputRef);

  const handleQueryChange = (next: string): void => {
    setQuery(next);
    onSearchChange(catalogSearchFor({ query: next, filter, fixture }));
  };

  const handleFilterChange = (next: CatalogFilter): void => {
    onSearchChange(catalogSearchFor({ query, filter: next, fixture }));
  };

  const handleToggleExpand = (name: string): void => {
    setExpandedNames((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  };

  return (
    <CatalogWorkspace
      catalog={Loaded.fromQuery(catalog)}
      query={query}
      filter={filter}
      expandedNames={expandedNames}
      theme={theme}
      searchInputRef={searchInputRef}
      onQueryChange={handleQueryChange}
      onFilterChange={handleFilterChange}
      onToggleExpand={handleToggleExpand}
      onRetry={() => {
        void catalog.refetch();
      }}
    />
  );
}
