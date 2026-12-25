import type {
  SavedItemDto,
  SavedKind,
} from "@shepherdjerred/orange/shared/types.ts";
import type { HnUpstream } from "./hn-upstream/types.ts";
import type { HnStore } from "./store-types.ts";

/**
 * A reader's saved items with their titles. Hacker News lists favorites only by
 * ID, so titles are looked up the first time they are shown, then stored.
 */
export async function loadSavedItems(
  deps: { readonly store: HnStore; readonly upstream: HnUpstream },
  accountId: string,
  kind: SavedKind | undefined,
): Promise<readonly SavedItemDto[]> {
  const items = await deps.store.listSavedItems(accountId, kind);
  const untitled = new Set(
    items
      .filter((item) => item.titleSnapshot === null)
      .map((item) => item.itemId),
  );
  if (untitled.size === 0) return items;

  try {
    const summaries = await deps.upstream.getItemSummaries([...untitled]);
    await deps.store.describeSavedItems(accountId, summaries);
  } catch (error) {
    // The list is still useful, and the next visit tries again.
    console.warn(
      JSON.stringify({
        level: "warn",
        service: "orange",
        message: "saved_item_lookup_failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return items;
  }
  return deps.store.listSavedItems(accountId, kind);
}
