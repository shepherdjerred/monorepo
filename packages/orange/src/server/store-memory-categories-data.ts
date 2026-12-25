import { THRESHOLD_MIN_PROBABILITY } from "@shepherdjerred/orange/shared/preset-categories.ts";
import {
  dedupeOrderedStrings,
  dedupeScoreInputs,
  type LlmSpendLedgerInput,
  type StoryCategoryScoreRecord,
  type StoryEnrichmentRecord,
  type UpsertStoryCategoryScoreInput,
  type UpsertStoryEnrichmentInput,
} from "./store-category-types.ts";
import type { MemoryStoreState } from "./store-memory-helpers.ts";

export function getMemoryStoryEnrichmentsByIds(
  state: MemoryStoreState,
  itemIds: readonly number[],
): ReadonlyMap<number, StoryEnrichmentRecord> {
  const map = new Map<number, StoryEnrichmentRecord>();
  for (const itemId of itemIds) {
    const existing = state.storyEnrichments.get(itemId);
    if (existing !== undefined) map.set(itemId, existing);
  }
  return map;
}

export function upsertMemoryStoryEnrichment(
  state: MemoryStoreState,
  input: UpsertStoryEnrichmentInput,
): StoryEnrichmentRecord {
  const existing = state.storyEnrichments.get(input.hnItemId);
  const record: StoryEnrichmentRecord = {
    hnItemId: input.hnItemId,
    url: input.url,
    canonicalUrl: input.canonicalUrl,
    domain: input.domain,
    contentSource: input.contentSource,
    extractedTitle: input.extractedTitle,
    excerpt: input.excerpt,
    contentHash: input.contentHash,
    mirrors: [...input.mirrors],
    tweetPreview: input.tweetPreview,
    enrichedAt: new Date(),
    categorizedAt: existing?.categorizedAt ?? null,
    commentScanCount: input.commentScanCount,
  };
  state.storyEnrichments.set(input.hnItemId, record);
  return record;
}

export function markMemoryStoryCategorized(
  state: MemoryStoreState,
  hnItemId: number,
  at: Date,
): void {
  const existing = state.storyEnrichments.get(hnItemId);
  if (existing !== undefined) {
    state.storyEnrichments.set(hnItemId, { ...existing, categorizedAt: at });
  }
}

export function getMemoryStoryCategoryScoresByIds(
  state: MemoryStoreState,
  itemIds: readonly number[],
  predicateHashes?: readonly string[],
): ReadonlyMap<number, readonly StoryCategoryScoreRecord[]> {
  const idSet = new Set(itemIds);
  if (idSet.size === 0) return new Map();
  const hashSet =
    predicateHashes === undefined ? null : new Set(predicateHashes);
  if (hashSet?.size === 0) return new Map();
  const grouped = new Map<number, StoryCategoryScoreRecord[]>();
  for (const score of state.storyCategoryScores.values()) {
    if (!idSet.has(score.hnItemId)) continue;
    if (hashSet !== null && !hashSet.has(score.predicateHash)) continue;
    const bucket = grouped.get(score.hnItemId);
    if (bucket === undefined) grouped.set(score.hnItemId, [score]);
    else bucket.push(score);
  }
  for (const list of grouped.values()) {
    list.sort(
      (a, b) =>
        b.probability - a.probability ||
        a.predicateHash.localeCompare(b.predicateHash),
    );
  }
  return grouped;
}

export function upsertMemoryStoryCategoryScores(
  state: MemoryStoreState,
  scores: readonly UpsertStoryCategoryScoreInput[],
): number {
  const deduped = dedupeScoreInputs(scores, new Date());
  for (const score of deduped) {
    const key = `${String(score.hnItemId)}:${score.predicateHash}`;
    state.storyCategoryScores.set(key, score);
  }
  return deduped.length;
}

export function countMemoryRecentScoreMatchesByHash(
  state: MemoryStoreState,
  predicateHashes: readonly string[],
  since: Date,
  minProbability = THRESHOLD_MIN_PROBABILITY.BALANCED,
): ReadonlyMap<string, number> {
  const unique = dedupeOrderedStrings(predicateHashes);
  const counts = new Map<string, number>();
  for (const hash of unique) counts.set(hash, 0);
  if (unique.length === 0) return counts;
  const sinceMs = since.getTime();
  for (const score of state.storyCategoryScores.values()) {
    const current = counts.get(score.predicateHash);
    if (current === undefined) continue;
    if (
      score.evaluatedAt.getTime() >= sinceMs &&
      score.probability >= minProbability
    ) {
      counts.set(score.predicateHash, current + 1);
    }
  }
  return counts;
}

export function getMemoryRecentEnrichedItemIds(
  state: MemoryStoreState,
  since: Date,
  limit: number,
): readonly number[] {
  const sinceMs = since.getTime();
  const matched: StoryEnrichmentRecord[] = [];
  for (const record of state.storyEnrichments.values()) {
    if (record.enrichedAt.getTime() >= sinceMs) matched.push(record);
  }
  matched.sort(
    (a, b) =>
      b.enrichedAt.getTime() - a.enrichedAt.getTime() ||
      b.hnItemId - a.hnItemId,
  );
  return matched.slice(0, Math.max(0, limit)).map((record) => record.hnItemId);
}

export function recordMemoryLlmSpend(
  state: MemoryStoreState,
  input: LlmSpendLedgerInput,
): void {
  state.llmSpendLedger.push({
    ...input,
    createdAt: new Date(),
  });
}

export function getMemoryMonthlyLlmSpendUsd(
  state: MemoryStoreState,
  monthKey: string,
): number {
  let total = 0;
  for (const entry of state.llmSpendLedger) {
    if (entry.monthKey === monthKey) total += entry.estimatedUsd;
  }
  return total;
}
