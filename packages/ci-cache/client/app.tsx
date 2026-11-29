import { useMemo, useRef, useState } from "react";
import {
  Banner,
  Button,
  State,
  useSearchShortcut,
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
  CacheFilterBar,
  CacheHeader,
  CacheShell,
  parseNamespaceFilter,
} from "./shell.tsx";
import { CacheHeadline, EntriesSection, NamespacesTable } from "./tables.tsx";
import {
  SummaryResponseSchema,
  type EntryViewTab,
  type NamespaceFilter,
  type SummaryResponse,
} from "./types.ts";

function readInitialSearchState(): {
  isDemo: boolean;
  query: string;
  selected: NamespaceFilter;
} {
  if (!("location" in globalThis)) {
    return { isDemo: false, query: "", selected: "overview" };
  }
  const params = new URLSearchParams(globalThis.location.search);
  return {
    isDemo: params.get("fixture") === "demo",
    query: params.get("q") ?? "",
    selected: parseNamespaceFilter(params.get("ns")),
  };
}

function syncUrlState(selected: NamespaceFilter, query: string): void {
  if (!("location" in globalThis) || !("history" in globalThis)) {
    return;
  }
  const url = new URL(globalThis.location.href);
  if (selected === "overview") {
    url.searchParams.delete("ns");
  } else {
    url.searchParams.set("ns", selected);
  }
  const trimmed = query.trim();
  if (trimmed === "") {
    url.searchParams.delete("q");
  } else {
    url.searchParams.set("q", query);
  }
  globalThis.history.replaceState(null, "", `${url.pathname}${url.search}`);
}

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

export function App({
  theme,
  initialSummary,
}: {
  theme: ThemeStore;
  initialSummary?: SummaryResponse;
}) {
  const initial = useMemo(() => readInitialSearchState(), []);
  const seeded = initialSummary ?? (initial.isDemo ? DEMO_SUMMARY : undefined);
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
  function retry() {
    void queryResult.refetch();
  }
  const [selected, setSelected] = useState<NamespaceFilter>(initial.selected);
  const [query, setQuery] = useState(initial.query);
  const [entryTab, setEntryTab] = useState<EntryViewTab>("largest");

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useSearchShortcut(searchInputRef);

  const handleSelectNamespace = (next: NamespaceFilter): void => {
    setSelected(next);
    syncUrlState(next, query);
  };

  const handleQueryChange = (next: string): void => {
    setQuery(next);
    syncUrlState(selected, next);
  };

  const summary = Loaded.getOrElse(telemetry, null);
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

  return (
    <CacheShell
      counts={counts}
      selected={selected}
      theme={theme}
      onSelect={handleSelectNamespace}
    >
      <main id="main">
        <CacheHeader selected={selected} />
        {summary === null ? null : <CacheHeadline summary={summary} />}
        <CacheFilterBar
          query={query}
          searchInputRef={searchInputRef}
          onQueryChange={handleQueryChange}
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
              />
              <EntriesSection
                tab={entryTab}
                entries={visibleEntries}
                generatedAt={data.generatedAt}
                onTabChange={setEntryTab}
              />
            </>
          )}
        </LoadingBlock>
      </main>
    </CacheShell>
  );
}
