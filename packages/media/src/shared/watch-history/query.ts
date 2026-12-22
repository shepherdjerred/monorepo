import type { WatchedCatalogItem, WatchedCatalogQuery } from "./contract.ts";

function compareWatchedItems(
  left: WatchedCatalogItem,
  right: WatchedCatalogItem,
  sort: WatchedCatalogQuery["sort"],
): number {
  switch (sort) {
    case "most_watched": {
      return (
        right.watchCount - left.watchCount ||
        right.lastWatchedAt.localeCompare(left.lastWatchedAt) ||
        left.title.localeCompare(right.title)
      );
    }
    case "title": {
      return (
        left.title.localeCompare(right.title) ||
        right.lastWatchedAt.localeCompare(left.lastWatchedAt)
      );
    }
    case "year": {
      return (
        (right.year ?? 0) - (left.year ?? 0) ||
        left.title.localeCompare(right.title)
      );
    }
    case "recent": {
      return (
        right.lastWatchedAt.localeCompare(left.lastWatchedAt) ||
        left.title.localeCompare(right.title)
      );
    }
  }
}

export function filterAndSortWatchedItems(
  items: readonly WatchedCatalogItem[],
  query: Pick<WatchedCatalogQuery, "kind" | "onDisk" | "sort" | "q">,
): WatchedCatalogItem[] {
  const needle = query.q?.trim().toLowerCase() ?? "";
  return items
    .filter((item) => {
      if (query.kind !== "all" && item.kind !== query.kind) return false;
      if (query.onDisk === "on_disk" && !item.onDisk) return false;
      if (query.onDisk === "off_disk" && item.onDisk) return false;
      if (needle !== "" && !item.title.toLowerCase().includes(needle))
        return false;
      return true;
    })
    .sort((left, right) => compareWatchedItems(left, right, query.sort));
}
