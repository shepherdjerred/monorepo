import {
  formatReportDisplayValue,
  type ReportAiPreviewSummary,
  type ReportResultColumn,
  type TemporalSeriesPoint,
  type VisualizationSnapshot,
} from "@scout-for-lol/data";

/** The most rows a card draws as bars. The table has the rest. */
const MOST_BARS = 5;

/** Results that are one row a subject. The rest keep the chart they asked for. */
const RANKED_KINDS = new Set(["TABLE", "LIST", "LEADERBOARD", "BAR_CHART"]);

export type RateRow = {
  key: string;
  name: string;
  /** 0 to 1. */
  rate: number;
  percent: string;
  games: number;
};

/** A ranked list of shares, led by the one the answer is about. */
export type RateAnswer = {
  headline: string;
  ring: { value: number; total: number };
  rows: RateRow[];
  /** "RiverQuartz 24 games, TidalWren 19." */
  games: string;
};

/** The rate the result is about, or null when it could be more than one. */
function rateColumn(
  columns: readonly ReportResultColumn[],
): ReportResultColumn | null {
  const values = columns.filter((column) => column.key !== "label");
  const rates = values.filter((column) => column.format === "percent");
  const [first] = rates;
  if (first === undefined) return null;
  return rates.length === 1 || values[0] === first ? first : null;
}

/**
 * The recorded counts behind each row. Null unless every row's value is
 * exactly the share its counts give, which rules out smoothed and stacked
 * series and any result stored before counts were.
 */
function countedPoints(
  preview: ReportAiPreviewSummary,
  visualization: VisualizationSnapshot,
  metric: string,
): TemporalSeriesPoint[] | null {
  const series = visualization.series.filter((item) => item.metric === metric);
  const [only] = series;
  if (only === undefined || series.length > 1) return null;
  const points = only.points.slice(0, preview.rows.length);
  const counted = preview.rows.every((row, index) => {
    const point = points[index];
    const value = row.values.find((entry) => entry.column === metric)?.value;
    if (point === undefined || typeof value !== "number") return false;
    const { sampleSize, successes } = point.evidence;
    return (
      successes !== undefined &&
      sampleSize > 0 &&
      point.value === value &&
      Math.abs(successes / sampleSize - value) < 0.0005
    );
  });
  return counted ? points : null;
}

function headlineFor(
  name: string,
  percent: string,
  label: string,
  ring: RateAnswer["ring"],
): string {
  const measure = label.trim().toLowerCase();
  if (/^win ?rate$/u.test(measure))
    return `${name}, ${String(ring.value)} of ${String(ring.total)} won`;
  // Only a label that is plain words can follow a percentage and still read.
  return /^[a-z][a-z ]{2,28} rate$/u.test(measure)
    ? `${name}, ${percent} ${measure}`
    : `${name}, ${percent}`;
}

/**
 * The answer as a ring and bars, or null when the result is not a ranked list
 * of shares with the counts behind them. Everything is read from recorded
 * fields; no number comes out of the prose.
 */
export function rateAnswer(
  preview: ReportAiPreviewSummary | null,
  visualization: VisualizationSnapshot | null,
): RateAnswer | null {
  if (
    preview === null ||
    visualization === null ||
    preview.rows.length === 0 ||
    visualization.bucket !== null ||
    !RANKED_KINDS.has(visualization.kind.toUpperCase())
  )
    return null;
  const column = rateColumn(preview.columns);
  const labelColumn = preview.columns.find((item) => item.key === "label");
  if (column === null || labelColumn === undefined) return null;
  const points = countedPoints(preview, visualization, column.key);
  if (points === null) return null;

  const rows = preview.rows.map((row, index): RateRow => {
    const point = points[index];
    const rate = point?.value ?? 0;
    return {
      key: `${String(index)}-${row.label}`,
      name: formatReportDisplayValue(labelColumn, row.label),
      rate,
      percent: `${String(Math.round(rate * 100))}%`,
      games:
        row.games ?? point?.evidence.games ?? point?.evidence.sampleSize ?? 0,
    };
  });
  const [first] = rows;
  const evidence = points[0]?.evidence;
  // The ring is about the first row, so that row has to be the answer.
  if (
    first === undefined ||
    evidence?.successes === undefined ||
    rows.some((row) => row.rate > first.rate)
  )
    return null;
  const ring = { value: evidence.successes, total: evidence.sampleSize };
  const shown = rows.slice(0, MOST_BARS);
  return {
    headline: headlineFor(first.name, first.percent, column.label, ring),
    ring,
    rows: shown,
    games: `${shown
      .map((row, index) =>
        index === 0
          ? `${row.name} ${String(row.games)} ${row.games === 1 ? "game" : "games"}`
          : `${row.name} ${String(row.games)}`,
      )
      .join(", ")}.`,
  };
}
