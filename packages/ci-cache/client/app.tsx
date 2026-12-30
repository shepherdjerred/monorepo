import { useCallback, useMemo, useRef, useState } from "react";
import {
  Banner,
  Button,
  ShortcutSheet,
  State,
  ToastProvider,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import {
  DEMO_SUMMARY,
  computeNamespaceGroupCounts,
  filterEntries,
  filterNamespaces,
} from "./fixture.ts";
import {
  copyText,
  dedupeEntries,
  entryKey,
  pageDocumentTitle,
} from "./helpers.ts";
import { BlobInspectorSheet } from "./inspector.tsx";
import { cacheSearchFor, type CacheSearch } from "./search.ts";
import { CacheFilterBar, CacheHeader, CacheShell } from "./shell.tsx";
import { useCacheShortcuts } from "./shortcuts.ts";
import { EntriesSection } from "./entries-table.tsx";
import { CacheHeadline, NamespacesTable } from "./tables.tsx";
import {
  SummaryResponseSchema,
  type EntryViewTab,
  type NamespaceFilter,
  type SummaryEntry,
  type SummaryResponse,
} from "./types.ts";

async function fetchSummary(signal: AbortSignal): Promise<SummaryResponse> {
  const response = await fetch("/api/summary", {
    headers: { Accept: "application/json" },
    signal,
  });
  if (!response.ok) {
    throw new Error(`Summary request failed (${String(response.status)})`);
  }
  const payload: unknown = await response.json();
  return SummaryResponseSchema.parse(payload);
}

function SummaryNotice({
  error,
  stale = false,
  onRetry,
}: {
  error: unknown;
  stale?: boolean;
  onRetry: () => void;
}) {
  return (
    <Banner
      severity={stale ? "warning" : "error"}
      role={stale ? "status" : "alert"}
      actions={<Button onClick={onRetry}>Retry</Button>}
    >
      {stale && "Showing the last known cache telemetry. Refresh failed: "}
      {Loaded.messageOf(error)}
    </Banner>
  );
}

function useCacheTelemetry(
  search: CacheSearch,
  initialSummary?: SummaryResponse,
) {
  const seeded =
    initialSummary ?? (search.fixture === "demo" ? DEMO_SUMMARY : undefined);
  const queryResult = useQuery({
    queryKey: ["ci-cache-summary", seeded === undefined ? "live" : "fixture"],
    queryFn: ({ signal }) => fetchSummary(signal),
    initialData: seeded,
    enabled: seeded === undefined,
    retry: false,
    refetchInterval: seeded === undefined ? 15_000 : false,
    refetchIntervalInBackground: true,
  });
  const telemetry = Loaded.fromQuery(queryResult);
  const retry = useCallback((): void => {
    void queryResult.refetch();
  }, [queryResult]);
  return {
    telemetry,
    summary: Loaded.getOrElse(telemetry, null),
    isFetching: queryResult.isFetching,
    retry,
  };
}

function useCacheFilters(
  search: CacheSearch,
  onSearchChange: (next: CacheSearch) => void,
) {
  const selected: NamespaceFilter = search.ns ?? "overview";
  const entryTab: EntryViewTab = search.tab ?? "largest";
  // The field keeps its own text so typing never waits on a navigation.
  const [query, setQuery] = useState(search.q ?? "");

  const handleSelectNamespace = useCallback(
    (next: NamespaceFilter): void => {
      onSearchChange(
        cacheSearchFor({
          selected: next,
          query,
          tab: entryTab,
          fixture: search.fixture,
        }),
      );
    },
    [entryTab, onSearchChange, query, search.fixture],
  );

  const handleQueryChange = useCallback(
    (next: string): void => {
      setQuery(next);
      onSearchChange(
        cacheSearchFor({
          selected,
          query: next,
          tab: entryTab,
          fixture: search.fixture,
        }),
      );
    },
    [entryTab, onSearchChange, search.fixture, selected],
  );

  const handleTabChange = useCallback(
    (next: EntryViewTab): void => {
      onSearchChange(
        cacheSearchFor({
          selected,
          query,
          tab: next,
          fixture: search.fixture,
        }),
      );
    },
    [onSearchChange, query, search.fixture, selected],
  );

  const handleToggleTab = useCallback((): void => {
    handleTabChange(entryTab === "largest" ? "recent" : "largest");
  }, [entryTab, handleTabChange]);

  const handleResetFilters = useCallback((): void => {
    setQuery("");
    onSearchChange(
      cacheSearchFor({
        selected: "overview",
        query: "",
        tab: entryTab,
        fixture: search.fixture,
      }),
    );
  }, [entryTab, onSearchChange, search.fixture]);

  return {
    selected,
    entryTab,
    query,
    handleSelectNamespace,
    handleQueryChange,
    handleTabChange,
    handleToggleTab,
    handleResetFilters,
  };
}

/**
 * The cache page. The route hands it the validated search and writes the
 * next search back (replacing the history entry, as typing a filter should).
 */
export function App({
  theme,
  search,
  onSearchChange,
  initialSummary,
}: {
  theme: ThemeStore;
  search: CacheSearch;
  onSearchChange: (next: CacheSearch) => void;
  initialSummary?: SummaryResponse;
}) {
  const { telemetry, summary, isFetching, retry } = useCacheTelemetry(
    search,
    initialSummary,
  );
  const {
    selected,
    entryTab,
    query,
    handleSelectNamespace,
    handleQueryChange,
    handleTabChange,
    handleToggleTab,
    handleResetFilters,
  } = useCacheFilters(search, onSearchChange);

  const [currentEntryKey, setCurrentEntryKey] = useState<string | undefined>(
    undefined,
  );
  const [inspectedEntry, setInspectedEntry] = useState<SummaryEntry | null>(
    null,
  );
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const counts = useMemo(
    () => computeNamespaceGroupCounts(summary?.namespaces ?? []),
    [summary],
  );

  const visibleNamespaces = useMemo(
    () => filterNamespaces(summary?.namespaces ?? [], selected, query),
    [query, selected, summary],
  );

  const visibleEntries = useMemo(() => {
    const sourceEntries =
      entryTab === "largest"
        ? (summary?.largestEntries ?? [])
        : (summary?.recentEntries ?? []);
    return filterEntries(sourceEntries, selected, query);
  }, [entryTab, query, selected, summary]);

  const allEntries = useMemo(
    () =>
      summary === null
        ? []
        : dedupeEntries(summary.largestEntries, summary.recentEntries),
    [summary],
  );

  const currentEntry = useMemo(
    () =>
      currentEntryKey === undefined
        ? undefined
        : visibleEntries.find((entry) => entryKey(entry) === currentEntryKey),
    [currentEntryKey, visibleEntries],
  );

  const { registry, mountRef } = useCacheShortcuts({
    blocked: inspectedEntry !== null || shortcutsOpen,
    hasQuery: query.trim() !== "",
    hasCurrentEntry: currentEntry !== undefined,
    searchInputRef,
    onSelectNamespace: handleSelectNamespace,
    onToggleTab: handleToggleTab,
    onRefresh: retry,
    onCopyCurrentKey: () => {
      if (currentEntry !== undefined) {
        copyText(currentEntry.key, "blob key");
      }
    },
    onClearQuery: () => {
      handleQueryChange("");
    },
    onToggleShortcuts: () => {
      setShortcutsOpen((prev) => !prev);
    },
  });

  return (
    <ToastProvider>
      <title>{pageDocumentTitle(selected)}</title>
      <CacheShell
        counts={counts}
        selected={selected}
        theme={theme}
        onSelect={handleSelectNamespace}
        entries={allEntries}
        onInspectEntry={setInspectedEntry}
        onRefresh={retry}
        onToggleTab={handleToggleTab}
        onOpenShortcuts={() => {
          setShortcutsOpen(true);
        }}
      >
        <main id="main" ref={mountRef}>
          <CacheHeader
            selected={selected}
            generatedAt={summary?.generatedAt}
            isFetching={isFetching}
            onRefresh={retry}
            onOpenShortcuts={() => {
              setShortcutsOpen(true);
            }}
          />
          {summary === null ? null : <CacheHeadline summary={summary} />}
          <CacheFilterBar
            query={query}
            selected={selected}
            namespaceCount={
              summary === null ? undefined : visibleNamespaces.length
            }
            entryCount={summary === null ? undefined : visibleEntries.length}
            searchInputRef={searchInputRef}
            onQueryChange={handleQueryChange}
            onResetFilters={handleResetFilters}
          />

          <LoadingBlock
            values={{ telemetry }}
            fallback={<State kind="loading">Loading cache telemetry…</State>}
            renderError={([failure]) => (
              <SummaryNotice error={failure.error} onRetry={retry} />
            )}
          >
            {({ telemetry: data }, { errors: [failure] }) => (
              <>
                {failure !== undefined && (
                  <SummaryNotice error={failure.error} stale onRetry={retry} />
                )}
                <NamespacesTable
                  namespaces={visibleNamespaces}
                  highWatermarkBytes={data.highWatermarkBytes}
                  generatedAt={data.generatedAt}
                  onSelectNamespace={handleSelectNamespace}
                />
                <EntriesSection
                  tab={entryTab}
                  entries={visibleEntries}
                  generatedAt={data.generatedAt}
                  currentRowKey={currentEntryKey}
                  onCurrentRowChange={setCurrentEntryKey}
                  onInspectEntry={setInspectedEntry}
                  onSelectNamespace={handleSelectNamespace}
                  onTabChange={handleTabChange}
                />
                <BlobInspectorSheet
                  entry={inspectedEntry}
                  generatedAt={data.generatedAt}
                  onOpenChange={(open) => {
                    if (!open) {
                      setInspectedEntry(null);
                    }
                  }}
                  onScopeNamespace={handleSelectNamespace}
                />
              </>
            )}
          </LoadingBlock>
          <ShortcutSheet
            registry={registry}
            open={shortcutsOpen}
            onOpenChange={setShortcutsOpen}
          />
        </main>
      </CacheShell>
    </ToastProvider>
  );
}
