/** Where each category's part of a stacked column starts and ends. */
export function stackColumns(
  rows: readonly (readonly (number | null)[])[],
  count: number,
) {
  return Array.from({ length: count }, (_, index) => {
    let total = 0;
    const parts = rows.flatMap((row, series) => {
      const value = row[index] ?? null;
      if (value === null) return [];
      if (value < 0) throw new Error("A column can't be negative");
      const from = total;
      total += value;
      return value === 0 ? [] : [{ series, from, to: total }];
    });
    return {
      parts,
      total,
      missing: rows.every((row) => (row[index] ?? null) === null),
    };
  });
}
