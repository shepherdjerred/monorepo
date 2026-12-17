/** Collections with a conventional spelling that capitalizing alone would miss. */
const COLLECTION_LABELS: Readonly<Record<string, string>> = { tv: "TV" };

/**
 * A library collection as people read it ("music" → "Music", "tv" → "TV"). Display only: filters
 * and addresses keep the collection's own name.
 */
export function collectionLabel(name: string): string {
  const known = COLLECTION_LABELS[name.toLowerCase()];
  if (known !== undefined) return known;
  return name.charAt(0).toLocaleUpperCase("en-US") + name.slice(1);
}
