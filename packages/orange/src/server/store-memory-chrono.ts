import type { StoryRankRecord, UpsertStoryRankInput } from "./store-types.ts";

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
      frontPageAt: existing?.frontPageAt ?? item.frontPageAt,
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

export function listMemoryTrackedStories(
  snapshots: ReadonlyMap<number, StoryRankRecord>,
  limit: number,
): readonly StoryRankRecord[] {
  return [...snapshots.values()]
    .toSorted(
      (a, b) =>
        b.storyTime.getTime() - a.storyTime.getTime() || b.itemId - a.itemId,
    )
    .slice(0, limit);
}

export function listMemoryFrontPageStories(
  snapshots: ReadonlyMap<number, StoryRankRecord>,
  from: Date,
  to: Date,
): readonly StoryRankRecord[] {
  return [...snapshots.values()].filter(
    ({ frontPageAt }) =>
      frontPageAt !== null && frontPageAt >= from && frontPageAt < to,
  );
}

export function listMemoryCurrentFrontPage(
  snapshots: ReadonlyMap<number, StoryRankRecord>,
  maxRank: number,
): readonly StoryRankRecord[] {
  return [...snapshots.values()].filter(
    ({ currentRank }) => currentRank !== null && currentRank <= maxRank,
  );
}

export function latestMemoryFrontPageAt(
  snapshots: ReadonlyMap<number, StoryRankRecord>,
  before: Date | null,
): Date | null {
  let latest: Date | null = null;
  for (const { frontPageAt } of snapshots.values()) {
    if (frontPageAt === null) continue;
    if (before !== null && frontPageAt >= before) continue;
    if (latest === null || frontPageAt > latest) latest = frontPageAt;
  }
  return latest;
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
