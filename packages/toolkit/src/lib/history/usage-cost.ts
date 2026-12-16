import type { Database } from "bun:sqlite";
import {
  MODELS,
  costForTextUsageInCatalog,
  type Catalog,
} from "@shepherdjerred/llm-models";
import { z } from "zod";
import { normalizeModelName } from "./sources/antigravity/antigravity-models.ts";
import {
  prepareAll,
  prepareGet,
  prepareRun,
  withPreparedStatement,
} from "./sqlite.ts";
import {
  UsageStoredColumnsSchema,
  parseHistorySourceName,
  usageTokenCountsFromRow,
  type HistorySourceName,
  type UsageEventEntry,
} from "./types.ts";

export type UsageCounts = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Anthropic-style: additive on top of `inputTokens`. */
  readonly cacheReadTokens: number;
  /** Anthropic-style: additive on top of `inputTokens`. */
  readonly cacheCreationTokens: number;
  /** OpenAI-style: a subset already included in `inputTokens`, billed at a discounted rate. */
  readonly cachedInputTokens: number;
  readonly reasoningTokens: number;
};

export const ZERO_USAGE: UsageCounts = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  cachedInputTokens: 0,
  reasoningTokens: 0,
};

export type UsageCost = {
  readonly costUsd: number | null;
  readonly costComplete: boolean;
  readonly costReported?: boolean;
};

function hasBillableTokens(usage: UsageCounts): boolean {
  return (
    usage.inputTokens > 0 ||
    usage.outputTokens > 0 ||
    usage.cacheReadTokens > 0 ||
    usage.cacheCreationTokens > 0
  );
}

function candidateCatalogCost(
  candidate: string,
  usage: UsageCounts,
  models: Catalog,
  at?: string,
): number | undefined {
  return costForTextUsageInCatalog(models, candidate, {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheCreationTokens,
    cachedInputTokens: usage.cachedInputTokens,
    ...(at === undefined ? {} : { at }),
  });
}

/**
 * Cost from the shared `@shepherdjerred/llm-models` catalog, trying each
 * candidate model id in order and stopping at the first priced match.
 * `cacheReadTokens`/`cacheCreationTokens` are additive on top of
 * `inputTokens` (the Anthropic convention); `cachedInputTokens` is a subset
 * already included in `inputTokens` (the OpenAI/Codex convention) — passing
 * it through as `cachedInputTokens` rather than folding it into an additive
 * field is what keeps `costForTextUsage` from billing the same tokens twice.
 * `costComplete` is false only when the document actually carried tokens the
 * catalog couldn't price (a session with zero tokens is trivially "complete").
 */
export function catalogCost(
  candidates: readonly string[],
  usage: UsageCounts,
  models: Catalog = MODELS,
  at?: string,
): UsageCost {
  for (const candidate of candidates) {
    const cost = candidateCatalogCost(candidate, usage, models, at);
    if (cost !== undefined) {
      return { costUsd: cost, costComplete: true };
    }
  }
  return { costUsd: null, costComplete: !hasBillableTokens(usage) };
}

/** Stable SHA-256 fingerprint of all model pricing entries (including date-effective `pricingPeriods`) in the catalog. */
export function pricingCatalogFingerprint(models: Catalog = MODELS): string {
  const entries = Object.keys(models)
    .toSorted()
    .map(
      (id) =>
        [
          id,
          models[id]?.pricing ?? null,
          models[id]?.pricingPeriods ?? null,
        ] as const,
    );
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(entries))
    .digest("hex");
}

/**
 * Model ids to try against the shared catalog for Grok: as reported, without
 * a provider prefix, and without the `-build` agent suffix.
 */
export function grokModelCandidates(model: string): readonly string[] {
  const unprefixed = model.replace(/^(?:x-ai|xai)\//u, "");
  const base = unprefixed.replace(/-build$/u, "");
  return [...new Set([model, unprefixed, base])];
}

/**
 * Candidate catalog ids for a logged Kimi model (`kimi-code/<id>` -> `kimi-<id>`).
 */
export function resolveKimiModelCandidates(model: string): readonly string[] {
  const bare = model.replace(/^kimi-code\//u, "");
  const api = bare.startsWith("kimi-") ? bare : `kimi-${bare}`;
  return [...new Set([model, api])];
}

function storedModelCandidates(
  source: HistorySourceName,
  model: string,
): readonly string[] {
  switch (source) {
    case "grok":
    case "grok-mirror": {
      return grokModelCandidates(model);
    }
    case "kimi":
    case "kimi-mirror": {
      return resolveKimiModelCandidates(model);
    }
    case "antigravity":
    case "antigravity-mirror": {
      const normalized = normalizeModelName(model);
      return normalized.startsWith("gemini-")
        ? [
            normalized,
            `google/${normalized}`,
            `gemini/${normalized}`,
            `vertex_ai/${normalized}`,
            `openrouter/google/${normalized}`,
          ]
        : [normalized];
    }
    case "claude":
    case "claude-mirror":
    case "codex":
    case "codex-mirror":
    case "conductor":
    case "conductor-mirror":
    case "cursor":
    case "cursor-mirror":
    case "muse":
    case "muse-mirror": {
      return [model];
    }
  }
}

export type RepriceOptions = {
  readonly models?: Catalog;
  readonly occurredAt?: string;
};

/** Recomputes catalog cost from a stored `usage_events` row without re-scanning transcripts. */
export function repriceStoredUsageEvent(
  source: HistorySourceName,
  model: string,
  counts: UsageCounts,
  options: RepriceOptions = {},
): UsageCost {
  const effectiveCounts =
    source === "grok" || source === "grok-mirror"
      ? {
          ...counts,
          cacheReadTokens: 0,
          cachedInputTokens: counts.cacheReadTokens,
        }
      : counts;
  return catalogCost(
    storedModelCandidates(source, model),
    effectiveCounts,
    options.models ?? MODELS,
    options.occurredAt,
  );
}

const PRICING_FINGERPRINT_KEY = "pricing_fingerprint";

const StoredUsageRowSchema = UsageStoredColumnsSchema.extend({
  rowid: z.number(),
  source: z.string(),
  occurred_at: z.string(),
  cost_reported: z.number(),
});

function repriceUsageRows(database: Database, models: Catalog): void {
  const rows = prepareAll(
    database,
    `SELECT rowid, source, occurred_at, model, input_tokens, output_tokens,
            cache_read_tokens, cache_creation_tokens, cached_input_tokens,
            reasoning_tokens, cost_usd, cost_complete, cost_reported
       FROM usage_events`,
  ).map((row: unknown) => StoredUsageRowSchema.parse(row));
  withPreparedStatement(
    database,
    "UPDATE usage_events SET cost_usd = ?, cost_complete = ? WHERE rowid = ?",
    (update) => {
      for (const row of rows) {
        // Preserve rows already settled from exact provider-reported billing (e.g. Grok `costUsdTicks`).
        if (row.cost_reported === 1) {
          continue;
        }
        const source = parseHistorySourceName(row.source, "in usage_events");
        const next = repriceStoredUsageEvent(
          source,
          row.model,
          usageTokenCountsFromRow(row),
          { models, occurredAt: row.occurred_at },
        );
        const nextComplete = next.costComplete ? 1 : 0;
        if (
          row.cost_usd !== next.costUsd ||
          row.cost_complete !== nextComplete
        ) {
          update.run(next.costUsd, nextComplete, row.rowid);
        }
      }
    },
  );
}

/**
 * Ensures `index_meta.pricing_fingerprint` matches `models`, repricing stored
 * `usage_events` rows in-place when the catalog pricing changed (or `forceReprice` is true).
 */
export function reconcileUsagePricing(
  database: Database,
  models: Catalog = MODELS,
  forceReprice = false,
): boolean {
  database.run(
    "CREATE TABLE IF NOT EXISTS index_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  const fingerprint = pricingCatalogFingerprint(models);
  const stored = prepareGet(
    database,
    "SELECT value FROM index_meta WHERE key = ?",
    PRICING_FINGERPRINT_KEY,
  );
  const previous =
    stored == null ? null : z.object({ value: z.string() }).parse(stored).value;
  if (!forceReprice && previous === fingerprint) {
    return false;
  }
  repriceUsageRows(database, models);
  prepareRun(
    database,
    "INSERT INTO index_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    PRICING_FINGERPRINT_KEY,
    fingerprint,
  );
  return true;
}

/** Cost a source already computed and reported itself (e.g. Grok's costUsdTicks). */
export function reportedCost(costUsd: number | null): UsageCost {
  return {
    costUsd,
    costComplete: costUsd !== null,
    ...(costUsd === null ? {} : { costReported: true }),
  };
}

export type UsageFieldLocation = {
  readonly filePath: string;
  readonly lineNumber: number;
};

/**
 * A field that's *present*, including an explicit JSON `null`, and isn't a
 * nonnegative safe integer is malformed data, not a legitimate zero.
 * Silently coercing it (as a bare `typeof value === "number"` check would)
 * understates tokens and cost the same way an unvalidated container field
 * would: the scan reports success and ingestion replaces the last good
 * index with a permanently-partial total. A negative count is rejected
 * rather than merely non-finite ones, since `Number.isFinite` alone accepts
 * it and a negative token count would silently subtract from
 * `catalogCost`'s totals rather than corrupting them loudly.
 */
function validatedUsageNumber(
  source: string,
  value: unknown,
  key: string,
  location: UsageFieldLocation,
): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(
      `Malformed ${source} usage field "${key}" on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  return value;
}

/**
 * A required count (input/output tokens — every real usage record reports
 * both) that's absent isn't a legitimate zero-usage turn; it's a sign the
 * usage object itself is truncated or the field was renamed upstream. Absent
 * throws exactly like malformed, unlike `optionalUsageNumber`. Shared across
 * Claude, Codex, and Grok, whose usage parsers all hit this same gap
 * independently.
 */
export function requiredUsageNumber(
  source: string,
  usage: Record<string, unknown>,
  key: string,
  location: UsageFieldLocation,
): number {
  const value = usage[key];
  if (value === undefined) {
    throw new TypeError(
      `Missing required ${source} usage field "${key}" on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  return validatedUsageNumber(source, value, key, location);
}

/**
 * A genuinely optional count (a cache or reasoning breakdown a given model
 * or turn may not report at all) defaults to zero when absent, but is
 * validated the same as a required field whenever it IS present — see
 * `validatedUsageNumber`.
 */
export function optionalUsageNumber(
  source: string,
  usage: Record<string, unknown>,
  key: string,
  location: UsageFieldLocation,
): number {
  const value = usage[key];
  return value === undefined
    ? 0
    : validatedUsageNumber(source, value, key, location);
}

// Requires an absolute RFC 3339 instant (explicit "Z" or numeric offset),
// matching the shape real usage timestamps use (e.g.
// "2026-09-10T02:53:22.232Z"). `Date.parse` alone isn't a sufficient gate:
// it also accepts an offset-less datetime (interpreted as local time — not
// a stable absolute instant across machines) and numeric-looking strings
// like "0", neither of which is a real usage timestamp.
const RFC3339_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

/**
 * A usage-bearing record's timestamp isn't just "present" — it must be a
 * real, absolute instant, since `history usage --since` compares stored
 * `occurred_at` values lexicographically. A nonempty but malformed or
 * non-absolute string would otherwise be stored verbatim and silently move
 * the event into or out of arbitrary date windows. Shared across Claude and
 * Codex, whose usage parsers both store a raw timestamp string.
 */
export function requiredAbsoluteTimestamp(
  source: string,
  timestamp: string | null,
  eventLabel: string,
  location: UsageFieldLocation,
): string {
  if (timestamp === null) {
    throw new TypeError(
      `${source} ${eventLabel} missing its timestamp on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  if (!RFC3339_TIMESTAMP.test(timestamp)) {
    throw new TypeError(
      `${source} ${eventLabel} has an invalid timestamp on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  const parsedMs = Date.parse(timestamp);
  if (Number.isNaN(parsedMs)) {
    throw new TypeError(
      `${source} ${eventLabel} has an invalid timestamp on line ${String(location.lineNumber)} in ${location.filePath}`,
    );
  }
  return new Date(parsedMs).toISOString();
}

/** One priced usage event, tagged with when it actually happened. */
export function usageEventEntry(
  occurredAt: string,
  model: string,
  usage: UsageCounts,
  cost: UsageCost,
): UsageEventEntry {
  return {
    occurredAt,
    model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    cachedInputTokens: usage.cachedInputTokens,
    reasoningTokens: usage.reasoningTokens,
    costUsd: cost.costUsd,
    costComplete: cost.costComplete,
    ...(cost.costReported === true ? { costReported: true } : {}),
  };
}
