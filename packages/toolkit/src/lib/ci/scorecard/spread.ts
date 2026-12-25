/** Nearest-rank percentile, as `distribution` in latency.ts computes. */
function nearestRank(sorted: readonly number[], fraction: number) {
  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
}

export type Spread = {
  readonly count: number;
  readonly p50Seconds: number | null;
  readonly p90Seconds: number | null;
};

export function spread(values: readonly (number | null)[]): Spread {
  const sorted = values
    .filter((value) => value !== null)
    .toSorted((left, right) => left - right);
  return {
    count: sorted.length,
    p50Seconds: nearestRank(sorted, 0.5),
    p90Seconds: nearestRank(sorted, 0.9),
  };
}

function minutes(seconds: number | null): string {
  return seconds === null ? "-" : `${(seconds / 60).toFixed(1)}m`;
}

export function spreadLine(label: string, value: Spread): string {
  return `  ${label.padEnd(14)} p50 ${minutes(value.p50Seconds).padStart(7)}  p90 ${minutes(value.p90Seconds).padStart(7)}  (n=${String(value.count)})`;
}

export function percent(part: number, whole: number): string {
  return whole === 0 ? "-" : `${((part / whole) * 100).toFixed(0)}%`;
}
