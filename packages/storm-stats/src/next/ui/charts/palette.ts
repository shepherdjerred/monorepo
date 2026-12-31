/**
 * The colours categories are told apart by. `charts.css` gives each a light and
 * a dark value. Pass the same key to every chart and filter that shows a
 * category, so it keeps its colour.
 *
 * The order is the default one. Neighbours in it stay apart for colour-blind
 * readers in both modes, so reorder only with the dataviz validator.
 */
export const CHART_COLORS = [
  "gold",
  "blue",
  "red",
  "teal",
  "orange",
  "purple",
  "slate",
  "green",
  "pink",
  "grey",
] as const;

export type ChartColor = (typeof CHART_COLORS)[number];

/** The CSS value of a colour, inside a chart. */
export function chartPaint(color: ChartColor): string {
  return `var(--stats-chart-${color})`;
}

/**
 * The colour of each name: its own `color`, or the next in order of first
 * appearance. A name keeps one colour however often it appears.
 */
export function namedColors(
  entries: readonly {
    readonly name: string;
    readonly color?: ChartColor | undefined;
  }[],
): ReadonlyMap<string, ChartColor> {
  const names = [...new Set(entries.map((entry) => entry.name))];
  return new Map(
    names.map((name, index) => {
      const chosen = entries.find(
        (entry) => entry.name === name && entry.color !== undefined,
      )?.color;
      const next = CHART_COLORS[index % CHART_COLORS.length] ?? "grey";
      return [name, chosen ?? next];
    }),
  );
}
