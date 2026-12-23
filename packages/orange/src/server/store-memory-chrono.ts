import type { ChronoFilter } from "@shepherdjerred/orange/shared/types.ts";
import type { StoryRankRecord, UpsertStoryRankInput } from "./store-types.ts";

const MEMORY_CHRONO_MAX_RANK: Readonly<Record<ChronoFilter, number | null>> = {
  top10: 10,
  top20: 20,
  top50pct: 15,
  homepage: 30,
  all: null,
};

export function upsertMemoryRankSnapshots(
  snapshots: Map<number, StoryRankRecord>,
  items: readonly UpsertStoryRankInput[],
  clearOtherCurrentRanks: boolean,
): number {
  const now = new Date();
  const seenIds = new Set<number>();
  for (const item of items) {
    seenIds.add(item.itemId);
    const existing = snapshots.get(item.itemId);
    const bestRank =
      existing === undefined
        ? item.rank
        : Math.min(existing.bestRank, item.rank);
    snapshots.set(item.itemId, {
      itemId: item.itemId,
      title: item.title,
      url: item.url,
      domain: item.domain,
      by: item.by,
      storyTime: item.storyTime,
      bestRank,
      currentRank: item.currentRank,
      score: item.score,
      descendants: item.descendants,
      firstSeenAt: existing?.firstSeenAt ?? now,
      lastSeenAt: now,
    });
  }
  if (clearOtherCurrentRanks) {
    for (const [itemId, record] of snapshots.entries()) {
      if (!seenIds.has(itemId) && record.currentRank !== null) {
        snapshots.set(itemId, { ...record, currentRank: null });
      }
    }
  }
  return seenIds.size;
}

export function queryMemoryChronoStories(
  snapshots: ReadonlyMap<number, StoryRankRecord>,
  input: {
    readonly filter: ChronoFilter;
    readonly beforeTime?: Date | undefined;
    readonly limit: number;
  },
): readonly StoryRankRecord[] {
  const maxRank = MEMORY_CHRONO_MAX_RANK[input.filter];
  const beforeMs = input.beforeTime?.getTime();
  const matched: StoryRankRecord[] = [];
  for (const record of snapshots.values()) {
    if (maxRank !== null && record.bestRank > maxRank) continue;
    if (beforeMs !== undefined && record.storyTime.getTime() >= beforeMs) {
      continue;
    }
    matched.push(record);
  }
  matched.sort(
    (a, b) =>
      b.storyTime.getTime() - a.storyTime.getTime() || b.itemId - a.itemId,
  );
  return matched.slice(0, input.limit);
}

export function getMemoryBestRanksByIds(
  snapshots: ReadonlyMap<number, StoryRankRecord>,
  itemIds: readonly number[],
): ReadonlyMap<number, number> {
  const map = new Map<number, number>();
  for (const itemId of itemIds) {
    const record = snapshots.get(itemId);
    if (record !== undefined) map.set(itemId, record.bestRank);
  }
  return map;
}
