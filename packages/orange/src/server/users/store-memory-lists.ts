import type { StoredHiddenItem } from "@shepherdjerred/orange/server/store-memory-helpers.ts";

export function listMemoryUpvotedItemIds(
  upvoted: ReadonlyMap<string, Set<number>>,
  accountId: string,
): readonly number[] {
  const set = upvoted.get(accountId);
  return set === undefined ? [] : [...set].toReversed();
}

export function listMemoryHiddenItemIds(
  hidden: ReadonlyMap<string, StoredHiddenItem>,
  accountId: string,
): readonly number[] {
  const items: number[] = [];
  for (const entry of hidden.values()) {
    if (entry.accountId === accountId) items.push(entry.itemId);
  }
  return items.toReversed();
}

export function mergeMemorySyncedHidden(
  hidden: Map<string, StoredHiddenItem>,
  accountId: string,
  itemIds: readonly number[],
): void {
  for (const itemId of itemIds) {
    const key = `${accountId}:${String(itemId)}`;
    if (!hidden.has(key)) {
      hidden.set(key, {
        accountId,
        itemId,
        syncedToHn: true,
        createdAt: new Date(),
      });
    }
  }
}
