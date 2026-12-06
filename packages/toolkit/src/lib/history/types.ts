import { z } from "zod";
import type { HistoryPaths } from "./paths.ts";

export const HISTORY_SOURCE_NAMES = [
  "conductor",
  "claude",
  "codex",
  "cursor",
  "antigravity",
  "grok",
  "kimi",
  "muse",
  "claude-mirror",
  "codex-mirror",
  "grok-mirror",
  "kimi-mirror",
  "muse-mirror",
  "antigravity-mirror",
  "cursor-mirror",
  "conductor-mirror",
] as const;

/** Sources that index other machines' sessions pulled by `brim sync`. */
export const MIRROR_HISTORY_SOURCE_NAMES = [
  "claude-mirror",
  "codex-mirror",
  "grok-mirror",
  "kimi-mirror",
  "muse-mirror",
  "antigravity-mirror",
  "cursor-mirror",
  "conductor-mirror",
] as const satisfies readonly (typeof HISTORY_SOURCE_NAMES)[number][];

const MIRROR_SOURCES: ReadonlySet<string> = new Set(
  MIRROR_HISTORY_SOURCE_NAMES,
);

/** True for a source whose sessions were spent on another machine. */
export function isMirrorSource(name: string): boolean {
  return MIRROR_SOURCES.has(name);
}

export const HistorySourceNameSchema = z.enum(HISTORY_SOURCE_NAMES);

export type HistorySourceName = z.infer<typeof HistorySourceNameSchema>;

export function parseHistorySourceName(
  value: string,
  context: string,
): HistorySourceName {
  const parsed = HistorySourceNameSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Unknown history source ${context}: ${value}`);
  }
  return parsed.data;
}

export type HistoryRuntimeRef = {
  readonly source: HistorySourceName;
  readonly runtimeId: string;
};

/**
 * One priced usage event, timestamped to when it actually happened — never
 * a whole-document lifetime total. `queryUsage` filters and aggregates these
 * by `occurredAt`, so a `--since` window only counts activity within it
 * instead of attributing an entire long-lived session's usage to whichever
 * window its last message happens to fall in.
 */
export type UsageEventEntry = {
  readonly occurredAt: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly cachedInputTokens: number;
  readonly reasoningTokens: number;
  readonly costUsd: number | null;
  readonly costComplete: boolean;
  /** True when `costUsd` came from provider-reported billing (e.g. Grok `costUsdTicks`). */
  readonly costReported?: boolean;
};

/** One tool invocation the agent made, named as the transcript names it. */
export type HistoryToolCall = {
  readonly name: string;
  readonly occurredAt: string | null;
};

/**
 * Per-session details derived while parsing. `machine` is null for this
 * machine's own sessions; mirror sources set the remote machine id.
 */
export type HistoryDocumentDetails = {
  readonly gitBranch: string | null;
  readonly machine: string | null;
  readonly messageCount: number;
  readonly toolCalls: readonly HistoryToolCall[];
};

export const EMPTY_DOCUMENT_DETAILS: HistoryDocumentDetails = {
  gitBranch: null,
  machine: null,
  messageCount: 0,
  toolCalls: [],
};

export type HistoryDocument = HistoryDocumentDetails & {
  readonly source: HistorySourceName;
  readonly sourceId: string;
  readonly title: string;
  readonly path: string;
  readonly workspace: string | null;
  readonly agent: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly runtimeId: string | null;
  readonly openingPromptHash: string | null;
  readonly dialogueText: string;
  readonly toolOutputText: string;
  readonly usageEvents: readonly UsageEventEntry[];
};

export type HistoryMessageRole = "user" | "assistant" | "tool" | "unknown";

export type HistoryMessage = {
  readonly role: HistoryMessageRole;
  readonly text: string;
  readonly createdAt: string | null;
  /** Set on tool invocations (not results) when the transcript names the tool. */
  readonly toolName?: string;
};

export type HistorySourceResult = {
  readonly source: HistorySourceName;
  readonly available: boolean;
  /**
   * The complete document set when `complete` is true, otherwise only the
   * documents whose files changed since the previous scan. `sourceIds` is
   * always the complete set, so ingest can retire vanished documents from
   * either shape.
   */
  readonly documents: readonly HistoryDocument[];
  readonly fingerprint: string;
  readonly error: string | null;
  readonly complete: boolean;
  readonly sourceIds: readonly string[];
  /** Non-fatal per-file diagnostics (e.g. corrupt mirrored files skipped). */
  readonly warnings?: readonly string[];
};

export type HistoryScanOptions = {
  /**
   * Bypass per-file caches and return the complete document set. The
   * daemon passes this for reindex, where ingest rebuilds from scratch.
   */
  readonly force?: boolean;
};

export type HistorySource = {
  readonly name: HistorySourceName;
  readonly label: string;
  scan: (
    paths: HistoryPaths,
    options?: HistoryScanOptions,
  ) => Promise<HistorySourceResult>;
  /**
   * Advances the source's incremental cache to its last scan. Called only
   * after that scan's results were ingested: a scan whose results are
   * dropped (a failed sibling scan, a failed ingest) must not advance, so
   * the next scan re-reads the same files. Sources without a cache omit
   * this and always scan fully.
   */
  commitScan?: () => void;
  read: (
    paths: HistoryPaths,
    records: readonly HistoryRecord[],
  ) => Promise<HistorySourceReadResult>;
};

export type HistoryRecord = {
  readonly id: number;
  readonly source: HistorySourceName;
  readonly sourceId: string;
  readonly title: string;
  readonly path: string;
  readonly workspace: string | null;
  readonly agent: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly excerpt: string | null;
};

export type IndexedHistoryRecord = HistoryRecord & {
  readonly runtimeId: string | null;
  readonly openingPromptHash: string | null;
};

export type HistoryGroupMember = Omit<HistoryRecord, "excerpt">;

export type HistoryResult = HistoryRecord & {
  readonly members: readonly HistoryGroupMember[];
};

export type HistorySourceReadResult = {
  readonly source: HistorySourceName;
  readonly messages: ReadonlyMap<string, readonly HistoryMessage[]>;
  readonly missingSourceIds: readonly string[];
  readonly error: string | null;
};

export type HistoryWarning = {
  readonly source: HistorySourceName;
  readonly message: string;
};

export type HistorySourceStatus = {
  readonly source: HistorySourceName;
  readonly label: string;
  readonly available: boolean;
  readonly indexedDocuments: number;
  readonly lastScanAt: string | null;
  readonly error: string | null;
};

export type UsageTotals = {
  readonly documentCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly cachedInputTokens: number;
  readonly reasoningTokens: number;
  readonly costUsd: number;
  readonly costComplete: boolean;
};

export type UsageBySource = UsageTotals & {
  readonly source: HistorySourceName;
};

export type UsageReport = {
  readonly total: UsageTotals;
  readonly bySource: readonly UsageBySource[];
};

/** SQLite `usage_events` model, token, and cost columns shared across readers and repricing. */
export const UsageStoredColumnsSchema = z.object({
  model: z.string(),
  input_tokens: z.number(),
  output_tokens: z.number(),
  cache_read_tokens: z.number(),
  cache_creation_tokens: z.number(),
  cached_input_tokens: z.number(),
  reasoning_tokens: z.number(),
  cost_usd: z.number().nullable(),
  cost_complete: z.number(),
});

export type UsageStoredColumns = z.infer<typeof UsageStoredColumnsSchema>;

export function usageTokenCountsFromRow(row: UsageStoredColumns): {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
  readonly cachedInputTokens: number;
  readonly reasoningTokens: number;
} {
  return {
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cacheReadTokens: row.cache_read_tokens,
    cacheCreationTokens: row.cache_creation_tokens,
    cachedInputTokens: row.cached_input_tokens,
    reasoningTokens: row.reasoning_tokens,
  };
}
