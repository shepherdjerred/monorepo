import type { GuideFormatCatalogEntry } from "#shared/quality-guide/view.ts";

/** Filter guide formats by human name, category, or ID, excluding chosen IDs. */
export function filterGuideFormats(
  formats: readonly GuideFormatCatalogEntry[],
  query: string,
  excludedIds: ReadonlySet<string>,
): GuideFormatCatalogEntry[] {
  const needle = query.trim().toLowerCase();
  return formats.filter((entry) => {
    if (excludedIds.has(entry.trashId)) return false;
    if (needle === "") return true;
    return (
      entry.name.toLowerCase().includes(needle) ||
      entry.category.toLowerCase().includes(needle) ||
      entry.trashId.toLowerCase().includes(needle)
    );
  });
}

/** Resolve human-readable label metadata for an existing override key. */
export function resolveFormatDisplay(
  trashId: string,
  catalog: readonly GuideFormatCatalogEntry[],
): { name: string; category: string | null; defaultScore: number | null } {
  const matched = catalog.find((entry) => entry.trashId === trashId);
  if (matched !== undefined) {
    return {
      name: matched.name,
      category: matched.category,
      defaultScore: matched.defaultScore,
    };
  }
  const shortId = trashId.length > 10 ? `${trashId.slice(0, 8)}…` : trashId;
  return { name: shortId, category: null, defaultScore: null };
}
