/** Rank every measured entry before search and paging. Equal scores share a
 * place and the next one skips ahead (1, 2, 2, 4). Missing scores have no rank. */
export function competitionRanks<Row>(
  rows: readonly Row[],
  measure: (row: Row) => number | null,
  group?: (row: Row) => string,
): ReadonlyMap<Row, number> {
  const entries = rows.flatMap((row) => {
    const value = measure(row);
    return value === null ? [] : [{ row, value, label: group?.(row) ?? "" }];
  });
  entries.sort((a, b) => a.label.localeCompare(b.label) || b.value - a.value);
  const ranks = new Map<Row, number>();
  let start = 0;
  let rank = 0;
  for (const [index, entry] of entries.entries()) {
    const previous = entries[index - 1];
    if (previous?.label !== entry.label) start = index;
    if (index === start || entry.value !== previous?.value)
      rank = index - start + 1;
    ranks.set(entry.row, rank);
  }
  return ranks;
}
