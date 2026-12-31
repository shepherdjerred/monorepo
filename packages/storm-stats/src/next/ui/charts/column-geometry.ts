/** Where each category's part of a stacked column starts and ends. */
export function stackColumns(
  series: readonly {
    readonly values: readonly (number | null)[];
    /** Stacks below zero; its values are still zero or more. */
    readonly down: boolean;
  }[],
  count: number,
) {
  return Array.from({ length: count }, (_, index) => {
    let up = 0;
    let down = 0;
    const parts = series.flatMap(({ values, down: below }, position) => {
      const value = values[index] ?? null;
      if (value === null) return [];
      if (value < 0) throw new Error("A column can't be negative");
      const near = below ? -down : up;
      if (below) down += value;
      else up += value;
      const far = below ? -down : up;
      return value === 0 ? [] : [{ series: position, near, far }];
    });
    return {
      parts,
      up,
      down,
      missing: series.every(({ values }) => (values[index] ?? null) === null),
    };
  });
}
