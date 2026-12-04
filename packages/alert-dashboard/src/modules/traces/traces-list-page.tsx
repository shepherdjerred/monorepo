import { Button, Section, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type {
  TraceListItem,
  TraceRange,
  TraceSource,
  TracesFacetsResponse,
} from "@shepherdjerred/llm-observability/llm-traces";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { RefreshCwIcon, XIcon } from "lucide-react";
import { useCallback, useId, useMemo } from "react";
import {
  useRouteSearch,
  useSearchUpdate,
  type SearchPatch,
} from "@shepherdjerred/console-client";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { tracesSearch } from "#client/routes/search.ts";
import { UrlTabBar } from "#client/ops/pages/cluster-page.tsx";
import { EngKpiStrip } from "#client/reports/reports-page.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import { formatValue } from "#shared/ops-format";
import "#styles/engineering.css";
import "#styles/platform.css";
import "#styles/reports.css";
import "#styles/visuals.css";
import "./traces.css";

import {
  tracesFacetsQuery,
  tracesKeys,
  tracesSearchInfiniteQuery,
} from "./traces-api.ts";
import {
  ageFromEpochMs,
  ARCHIVE_RANGES,
  parseTracesUrlState,
  TEMPO_RANGES,
} from "./traces-format.ts";
import {
  TracesFilterToolbar,
  TracesResultsTable,
} from "./traces-list-sections.tsx";

const SOURCE_TABS = ["tempo", "archive"] as const;
const SOURCE_TAB_LABELS: Readonly<Record<TraceSource, string>> = {
  tempo: "Live Tempo (30d)",
  archive: "Archive index (365d)",
};

function buildTracesKpis(input: {
  readonly items: readonly TraceListItem[];
  readonly truncated: boolean;
  readonly source: TraceSource;
  readonly range: TraceRange;
  readonly facets: TracesFacetsResponse;
}): readonly {
  readonly label: string;
  readonly val: string;
  readonly hint: string;
  readonly sev: Severity;
}[] {
  const { items, truncated, source, range, facets } = input;
  const errorCount = items.filter((item) => item.errorCount > 0).length;
  let inputSum = 0;
  let cachedSum = 0;
  let outputSum = 0;
  let toolIoCount = 0;
  for (const item of items) {
    inputSum += item.inputTokens ?? 0;
    cachedSum += item.cachedInputTokens ?? 0;
    outputSum += item.outputTokens ?? 0;
    if (item.hasToolIo) toolIoCount += 1;
  }

  return [
    {
      label: "Matched traces",
      val: `${String(items.length)}${truncated ? "+" : ""}`,
      hint:
        source === "tempo"
          ? `Live Tempo · ${range} window`
          : `SeaweedFS index · ${range} window`,
      sev: "info",
    },
    {
      label: "Error traces",
      val: String(errorCount),
      hint:
        errorCount === 0
          ? "Zero errored traces in view"
          : "Traces with errored spans in view",
      sev: errorCount > 0 ? "error" : "ok",
    },
    {
      label: "Input & cache tokens",
      val: formatValue(inputSum, "tokens"),
      hint: `${formatValue(cachedSum, "tokens")} cached input read`,
      sev: "ok",
    },
    {
      label: "Output tokens",
      val: formatValue(outputSum, "tokens"),
      hint: `${String(toolIoCount)} traces with tool or command I/O`,
      sev: "ok",
    },
    {
      label: "Archive index",
      val: `${String(facets.indexedTraces)} traces`,
      hint: `${String(facets.indexedSpans)} spans · synced ${ageFromEpochMs(facets.latestWatermarkUpdatedAtMs)}`,
      sev: facets.archiveConfigured ? "ok" : "unknown",
    },
  ];
}

export function TracesListPage(): React.JSX.Element {
  const urlSearch = useRouteSearch(tracesSearch);
  const update = useSearchUpdate();
  const queryClient = useQueryClient();
  const baseId = useId();

  const { source, query } = useMemo(
    () => parseTracesUrlState(urlSearch),
    [urlSearch],
  );
  const facetsLoaded = Loaded.fromQuery(
    useQuery(tracesFacetsQuery(query.range)),
  );
  const searchQuery = useInfiniteQuery(tracesSearchInfiniteQuery(query));
  const searchLoaded = Loaded.fromQuery(searchQuery);

  const setParamPatch = useCallback(
    (patch: SearchPatch) => {
      update(
        Object.fromEntries(
          Object.entries(patch).map(([key, value]) => [
            key,
            value === "" ? undefined : value,
          ]),
        ),
        { replace: true },
      );
    },
    [update],
  );

  const selectSourceTab = useCallback(
    (nextSource: TraceSource) => {
      const curRange = urlSearch.range;
      if (nextSource === "archive") {
        update(
          {
            source: "archive",
            ...(curRange === undefined || curRange === "1h" || curRange === "6h"
              ? { range: "365d" }
              : {}),
          },
          { replace: true },
        );
      } else {
        update(
          {
            source: undefined,
            ...(curRange === "90d" || curRange === "365d"
              ? { range: "24h" }
              : {}),
          },
          { replace: true },
        );
      }
    },
    [urlSearch.range, update],
  );

  const hasActiveFilters =
    query.service !== undefined ||
    query.workload !== undefined ||
    query.provider !== undefined ||
    query.model !== undefined ||
    query.status !== "all" ||
    query.q !== undefined;

  // Every filter goes; the archive stays on the archive, over its full year.
  const resetFilters = useCallback(() => {
    update(
      {
        ...Object.fromEntries(
          Object.keys(urlSearch).map((key) => [key, undefined]),
        ),
        ...(source === "archive" ? { source: "archive", range: "365d" } : {}),
      },
      { replace: true },
    );
  }, [source, urlSearch, update]);

  const rangeOptions = source === "archive" ? ARCHIVE_RANGES : TEMPO_RANGES;

  return (
    <main className="eng-page traces-page">
      <title>Traces · Hub</title>
      <PageHeading
        meta="LLM trajectories · Tempo &amp; SeaweedFS"
        title="Traces"
      >
        <Button
          type="button"
          onClick={() => {
            void queryClient.invalidateQueries({ queryKey: tracesKeys.all });
          }}
        >
          <RefreshCwIcon aria-hidden="true" />
          Refresh
        </Button>
      </PageHeading>

      <LoadingBlock
        values={{ facets: facetsLoaded, search: searchLoaded }}
        fallback={<State kind="loading">Loading LLM traces…</State>}
        renderError={() => (
          <State kind="error">
            LLM trace search and archive index are unavailable.
          </State>
        )}
      >
        {({ facets, search }, meta) => {
          const items = search.pages.flatMap((page) => page.items);
          const lastPage = search.pages.at(-1);
          const truncated =
            Boolean(lastPage?.truncated) || searchQuery.hasNextPage;
          const kpis = buildTracesKpis({
            items,
            truncated,
            source,
            range: query.range,
            facets,
          });

          return (
            <>
              <StaleNotice errors={meta.errors} />

              <EngKpiStrip items={kpis} />

              <UrlTabBar
                label="Trace storage source"
                tabs={SOURCE_TABS}
                labels={SOURCE_TAB_LABELS}
                active={source}
                onSelect={selectSourceTab}
              />

              <Section
                title={
                  source === "tempo"
                    ? "Live Tempo LLM traces"
                    : "SeaweedFS archived LLM traces"
                }
                actions={
                  hasActiveFilters ? (
                    <Button
                      type="button"
                      className="rep-reset-btn"
                      onClick={resetFilters}
                    >
                      <XIcon aria-hidden="true" />
                      <span>Reset</span>
                    </Button>
                  ) : undefined
                }
              >
                <p className="rep-panel-sub traces-sub">
                  {source === "tempo"
                    ? "Full OTLP distributed traces enriched with indexed token & tool metadata."
                    : "365-day SQLite span index backed by on-demand SeaweedFS gzipped envelopes."}
                </p>

                <TracesFilterToolbar
                  baseId={baseId}
                  searchText={urlSearch.q ?? ""}
                  query={query}
                  rangeOptions={rangeOptions}
                  facets={facets}
                  onPatch={setParamPatch}
                />

                <TracesResultsTable
                  label={
                    source === "tempo"
                      ? "Live Tempo LLM traces"
                      : "SeaweedFS archived LLM traces"
                  }
                  items={items}
                />

                {searchQuery.hasNextPage ? (
                  <div className="traces-load-more">
                    <Button
                      type="button"
                      disabled={searchQuery.isFetchingNextPage}
                      onClick={() => {
                        void searchQuery.fetchNextPage();
                      }}
                    >
                      {searchQuery.isFetchingNextPage
                        ? "Loading more…"
                        : "Load more traces"}
                    </Button>
                  </div>
                ) : null}
              </Section>
            </>
          );
        }}
      </LoadingBlock>
    </main>
  );
}
