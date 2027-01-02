/** DuckDB's sample statistics in JS: NULL when the sample is too small. */

export function mean(values: number[]): number | null {
  return values.length === 0
    ? null
    : values.reduce((total, value) => total + value, 0) / values.length;
}

/** Sample standard deviation, as DuckDB's STDDEV: NULL below two values. */
export function sampleStddev(values: number[]): number | null {
  if (values.length < 2) return null;
  const average = mean(values) ?? 0;
  const variance =
    values.reduce((total, value) => total + (value - average) ** 2, 0) /
    (values.length - 1);
  return Math.sqrt(variance);
}

/** QUANTILE_CONT: linear interpolation between the two neighbouring values. */
export function quantileCont(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = values.toSorted((left, right) => left - right);
  const position = q * (sorted.length - 1);
  const lower = sorted[Math.floor(position)];
  const upper = sorted[Math.ceil(position)];
  if (lower === undefined || upper === undefined) {
    throw new Error("unreachable: quantile position outside the sample");
  }
  return lower + (upper - lower) * (position - Math.floor(position));
}
