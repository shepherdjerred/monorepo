import {
  evidenceGames,
  isLowSampleGameCount,
  type VisualizationSnapshot,
} from "@scout-for-lol/data";
import { format as echartsFormat } from "echarts/core";
import {
  formatPercent,
  formatSeriesAbsoluteDelta,
  formatSeriesValue,
  formatValue,
  isPercentageSeries,
} from "#src/html/snapshot/visualization-value-format.ts";

function asNumberOrNull(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function formatCalendarSeriesValue(
  snapshot: VisualizationSnapshot,
  series: VisualizationSnapshot["series"][number] | undefined,
  value: number | null,
): string {
  return series === undefined
    ? formatValue(value)
    : formatSeriesValue(snapshot, series, value);
}

function formatCalendarComparisonLine(
  snapshot: VisualizationSnapshot,
  series: VisualizationSnapshot["series"][number] | undefined,
  data: unknown[],
): string {
  const comparison = asNumberOrNull(data[2]);
  const absolute = asNumberOrNull(data[3]);
  const percentage = asNumberOrNull(data[4]);
  const formattedComparison = formatCalendarSeriesValue(
    snapshot,
    series,
    comparison,
  );
  const formattedAbsolute =
    series === undefined
      ? formatValue(absolute)
      : formatSeriesAbsoluteDelta(snapshot, series, absolute);
  return `Baseline: ${formattedComparison} · Δ ${formattedAbsolute} · ${formatPercent(percentage)}`;
}

export function calendarTooltipText(
  snapshot: VisualizationSnapshot,
  input: unknown,
): string {
  if (typeof input !== "object" || input === null || !("data" in input)) {
    return "";
  }
  const data = input.data;
  if (!Array.isArray(data)) return "";
  const label = echartsFormat.encodeHTML(String(data[0]));
  const value = asNumberOrNull(data[1]);
  const sampleSize = asNumberOrNull(data[5]) ?? 0;
  const series = snapshot.series[0];
  const formattedValue = formatCalendarSeriesValue(snapshot, series, value);
  const gameBasis = calendarGameBasis(series, sampleSize);
  const lines = [`${label}: ${formattedValue}${gameBasis}`];
  if (
    series !== undefined &&
    isPercentageSeries(snapshot, series) &&
    isLowSampleGameCount(evidenceGames({ games: sampleSize, sampleSize }))
  ) {
    lines.push("Fewer than 10 games — treat this rate as indicative only.");
  }
  if (snapshot.temporal?.comparison !== undefined) {
    lines.push(formatCalendarComparisonLine(snapshot, series, data));
  }
  return lines.join("<br/>");
}

function calendarGameBasis(
  series: VisualizationSnapshot["series"][number] | undefined,
  sampleSize: number,
): string {
  return series?.metric === "rank_position"
    ? ""
    : ` (Based on ${sampleSize.toString()} games)`;
}
