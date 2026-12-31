/** Splits a series at its gaps, so a line never crosses missing days. */
export function lineRuns(values: readonly (number | null)[]) {
  const runs: { readonly index: number; readonly value: number }[][] = [];
  let open = false;
  for (const [index, value] of values.entries()) {
    if (value === null) {
      open = false;
      continue;
    }
    if (!open) runs.push([]);
    open = true;
    runs.at(-1)?.push({ index, value });
  }
  return runs;
}
