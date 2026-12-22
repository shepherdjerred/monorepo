import type { ArchiveFacetsSummary } from "@shepherdjerred/llm-observability/archive-index";
import type {
  ArchivedSpanIndexRow,
  LlmArchiveIngestRequest,
  LlmArchiveIngestResponse,
  LlmArchiveWatermarksResponse,
  TraceListItem,
  TracesSearchQuery,
  TracesSearchResponse,
} from "@shepherdjerred/llm-observability/llm-traces";

/**
 * Storage contract for Hub's LLM trace archive index.
 *
 * Production runs on PostgreSQL (`PostgresLlmTraceArchiveStore` over Hub's
 * Prisma client); fixture servers and unit tests may supply the in-memory
 * `LlmTraceArchiveStore` from `@shepherdjerred/llm-observability/archive-index`.
 */
export type TraceArchiveStore = {
  readonly ping: () => boolean | Promise<boolean>;
  readonly close: () => void | Promise<void>;
  readonly ingest: (
    request: LlmArchiveIngestRequest,
  ) => LlmArchiveIngestResponse | Promise<LlmArchiveIngestResponse>;
  readonly watermarks: () =>
    | LlmArchiveWatermarksResponse
    | Promise<LlmArchiveWatermarksResponse>;
  readonly searchTraces: (
    query: TracesSearchQuery,
    nowMs?: number,
  ) => TracesSearchResponse | Promise<TracesSearchResponse>;
  readonly facets: (
    fromMs?: number,
    toMs?: number,
  ) => ArchiveFacetsSummary | Promise<ArchiveFacetsSummary>;
  readonly spansForTrace: (
    traceId: string,
  ) => ArchivedSpanIndexRow[] | Promise<ArchivedSpanIndexRow[]>;
  readonly summariesByTraceIds: (
    traceIds: readonly string[],
  ) =>
    | ReadonlyMap<string, TraceListItem>
    | Promise<ReadonlyMap<string, TraceListItem>>;
};
