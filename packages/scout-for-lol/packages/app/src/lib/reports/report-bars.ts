/** What a stored run holds that can be drawn as ranked bars. */
import type {
  TemporalSeries,
  VisualizationSnapshot,
} from "@scout-for-lol/data";
import {
  formatSeriesValue,
  isPercentageSeries,
} from "@scout-for-lol/report/html/snapshot/visualization-value-format.ts";

/** The kinds that are otherwise posted as text, with no chart of their own. */
const LIST_KINDS: ReadonlySet<string> = new Set([
  "TABLE",
  "LIST",
  "LEADERBOARD",
]);

export type ReportBar = { name: string; value: string; share: number };

export type ReportBars = { measure: string; bars: ReportBar[] };

function isNumber(series: TemporalSeries): boolean {
  return (
    series.displayKind !== "text" &&
    series.displayKind !== "timestamp" &&
    series.points.every((point) => point.value !== null && point.value >= 0)
  );
}

/** Stored rows keep the report's order, so this is the column it ranks by. */
function isDescending(series: TemporalSeries): boolean {
  return series.points.every(
    (point, index) =>
      (point.value ?? 0) <= (series.points[index - 1]?.value ?? Infinity),
  );
}

function rate(value: number, digits: number): string {
  return `${(value * 100).toFixed(digits)}%`;
}

/** "67%", with a decimal only when two different rates would read alike. */
function percentWords(values: readonly number[]): (value: number) => string {
  const alike = values.some((value) =>
    values.some(
      (other) => other !== value && rate(other, 0) === rate(value, 0),
    ),
  );
  return (value) => rate(value, alike ? 1 : 0);
}

/**
 * Bars for a run whose rows are a name and a number: one grouping, no time
 * buckets, at least two rows. Anything else returns nothing.
 */
export function reportBars(
  snapshot: VisualizationSnapshot | null,
): ReportBars | undefined {
  if (snapshot?.bucket !== null) return undefined;
  if (!LIST_KINDS.has(snapshot.kind) || snapshot.display.sparkline) {
    return undefined;
  }
  // "All:<column>" is how a series of a single grouping is stored.
  const measures = snapshot.series.filter(
    (series) => series.id === `All:${series.metric}` && isNumber(series),
  );
  const series = measures.find((entry) => isDescending(entry)) ?? measures[0];
  if (series === undefined || series.points.length < 2) return undefined;
  const values = series.points.map((point) => point.value ?? 0);
  // A rate's bar runs from 0 to 100%; a count fills up to the biggest row.
  const percent = isPercentageSeries(snapshot, series);
  const full = percent ? 1 : Math.max(...values);
  if (full <= 0) return undefined;
  const wordsFor = percent
    ? percentWords(values)
    : (value: number) => formatSeriesValue(snapshot, series, value);
  const words = series.metric.replaceAll("_", " ");
  return {
    measure: words.charAt(0).toUpperCase() + words.slice(1),
    bars: series.points.map((point) => ({
      name: point.label,
      value: wordsFor(point.value ?? 0),
      share: Math.min((point.value ?? 0) / full, 1),
    })),
  };
}
