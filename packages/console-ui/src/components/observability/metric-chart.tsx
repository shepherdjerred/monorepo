import { useCallback, useMemo } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { State } from "@shepherdjerred/console-ui/components/state.tsx";
import {
  formatBytes,
  formatCount,
  formatDuration,
  formatPercent,
} from "@shepherdjerred/console-ui/format/format.ts";
import type {
  ResolvedTheme,
  ThemeStore,
} from "@shepherdjerred/console-ui/theme.ts";
import { tokens } from "@shepherdjerred/console-ui/tokens.ts";

export type MetricChartSeries = {
  readonly name: string;
  /** `[epochSeconds, value]` pairs. */
  readonly points: readonly (readonly [number, number | null])[];
};

export type MetricChartMode = "line" | "stacked-area" | "bar";

export type MetricChartUnit = "number" | "percent" | "bytes" | "ms" | "rate";

export type MetricChartThreshold = {
  readonly value: number;
  readonly label: string;
  readonly tone?: "warning" | "error";
};

export type MetricChartRange = {
  readonly fromMs: number;
  readonly toMs: number;
};

export type MetricChartProps = {
  readonly series: readonly MetricChartSeries[];
  readonly label: string;
  readonly height?: number;
  readonly mode?: MetricChartMode;
  readonly unit?: MetricChartUnit;
  readonly formatValue?: (value: number | null) => string;
  readonly threshold?: MetricChartThreshold;
  readonly syncKey?: string;
  /** Explicit resolved theme (`"light"` or `"dark"`). */
  readonly theme?: ResolvedTheme;
  /** Optional `ThemeStore` subscription so chart canvas colors track toggles automatically. */
  readonly themeStore?: ThemeStore;
  /**
   * Enables horizontal drag-to-zoom selection and reports the selected
   * `[fromMs, toMs]` window to the caller.
   */
  readonly onRangeSelect?: (range: MetricChartRange) => void;
  readonly emptyMessage?: string;
};

const syncGroups = new Map<string, ReturnType<typeof uPlot.sync>>();

function getSyncGroup(key: string): ReturnType<typeof uPlot.sync> {
  const existing = syncGroups.get(key);
  if (existing !== undefined) return existing;
  const created = uPlot.sync(key);
  syncGroups.set(key, created);
  return created;
}

function useChartTheme(
  theme: ResolvedTheme | undefined,
  themeStore: ThemeStore | undefined,
): ResolvedTheme {
  const fromStore = themeStore?.useResolvedTheme();
  if (fromStore !== undefined) return fromStore;
  if (theme !== undefined) return theme;
  if (
    "document" in globalThis &&
    globalThis.document.documentElement.dataset["theme"] === "dark"
  ) {
    return "dark";
  }
  return "light";
}

function defaultFormatValue(
  value: number | null,
  unit: MetricChartUnit,
): string {
  if (value === null || !Number.isFinite(value)) return "—";
  switch (unit) {
    case "percent":
      return formatPercent(value / 100);
    case "bytes":
      return formatBytes(value);
    case "ms":
      return formatDuration(value);
    case "rate":
      return `${value.toFixed(value >= 10 ? 1 : 2)}/s`;
    case "number":
      return Number.isInteger(value) ? formatCount(value) : value.toFixed(2);
  }
}

/** Joins series onto a sorted unique epoch-seconds X-axis. */
export function alignMetricSeries(
  series: readonly MetricChartSeries[],
): uPlot.AlignedData {
  const timestamps = new Set<number>();
  for (const entry of series) {
    for (const [ts] of entry.points) timestamps.add(ts);
  }
  const xs = [...timestamps].toSorted((a, b) => a - b);
  const indexByTs = new Map<number, number>();
  xs.forEach((ts, idx) => {
    indexByTs.set(ts, idx);
  });
  const ys: (number | null)[][] = series.map((entry) => {
    const values = Array.from<number | null>({ length: xs.length }).fill(null);
    for (const [ts, val] of entry.points) {
      const idx = indexByTs.get(ts);
      if (idx !== undefined) values[idx] = val;
    }
    return values;
  });
  return [xs, ...ys];
}

function seriesStrokes(theme: ResolvedTheme): readonly string[] {
  const palette = tokens[theme];
  return [
    palette.accent,
    palette["sev-info"],
    palette["sev-warning"],
    palette["sev-error"],
    palette["sev-ok"],
    palette.muted,
  ];
}

function withAlpha(hex: string, alpha: number): string {
  const numeric = Number.parseInt(hex.replace(/^#/, ""), 16);
  const red = (numeric >> 16) & 0xff;
  const green = (numeric >> 8) & 0xff;
  const blue = numeric & 0xff;
  return `rgb(${String(red)} ${String(green)} ${String(blue)} / ${String(alpha)})`;
}

function drawThresholdOverlay(
  plot: uPlot,
  threshold: MetricChartThreshold,
  palette: (typeof tokens)[ResolvedTheme],
): void {
  const rawY = plot.valToPos(threshold.value, "y", true);
  if (!Number.isFinite(rawY)) return;
  const ratio = uPlot.pxRatio || 1;
  const lineY = Math.round(rawY) + 0.5;
  const stroke =
    threshold.tone === "error" ? palette["sev-error"] : palette["sev-warning"];
  const { ctx, bbox } = plot;
  ctx.save();
  ctx.beginPath();
  ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
  ctx.clip();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(1, Math.round(ratio));
  ctx.setLineDash([Math.round(4 * ratio), Math.round(3 * ratio)]);
  ctx.beginPath();
  ctx.moveTo(bbox.left, lineY);
  ctx.lineTo(bbox.left + bbox.width, lineY);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = stroke;
  ctx.font = `600 ${String(Math.round(10 * ratio))}px "Berkeley Mono", ui-monospace, monospace`;
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.fillText(
    threshold.label,
    bbox.left + bbox.width - 4 * ratio,
    lineY - 3 * ratio,
  );
  ctx.restore();
}

function attachChartResizeObserver(
  container: HTMLElement,
  chart: uPlot,
  chartHeight: number,
): () => void {
  const resizeObserver = new ResizeObserver((entries) => {
    const nextWidth = entries[0]?.contentRect.width ?? 0;
    if (nextWidth > 0) {
      chart.setSize({ width: Math.max(nextWidth, 240), height: chartHeight });
    }
  });
  resizeObserver.observe(container);
  return () => {
    resizeObserver.disconnect();
    chart.destroy();
  };
}

function restingLegendIndexes(data: uPlot.AlignedData): (number | null)[] {
  const xs = data[0];
  const lastX = xs.length > 0 ? xs.length - 1 : null;
  return [
    lastX,
    ...data.slice(1).map((values) => {
      for (let i = values.length - 1; i >= 0; i -= 1) {
        if (values[i] !== null && values[i] !== undefined) return i;
      }
      return null;
    }),
  ];
}

/**
 * Reusable uPlot time-series chart with hover crosshair, reactive light/dark
 * design tokens, optional threshold line, and drag-to-zoom time-range
 * selection callback (`onRangeSelect`).
 */
export function MetricChart({
  series,
  label,
  height = 200,
  mode = "line",
  unit = "number",
  formatValue,
  threshold,
  syncKey,
  theme,
  themeStore,
  onRangeSelect,
  emptyMessage = "No metric samples in this time range.",
}: MetricChartProps): React.JSX.Element {
  const resolvedTheme = useChartTheme(theme, themeStore);
  const aligned = useMemo(() => alignMetricSeries(series), [series]);
  const hasPoints = aligned[0].length > 0;

  const mount = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null || !hasPoints) return;
      const palette = tokens[resolvedTheme];
      const strokes = seriesStrokes(resolvedTheme);
      const format = (val: number | null): string =>
        formatValue === undefined
          ? defaultFormatValue(val, unit)
          : formatValue(val);
      const axis: uPlot.Axis = {
        stroke: palette.muted,
        grid: { stroke: palette["line-soft"], width: 1 },
        ticks: { stroke: palette.line, width: 1, size: 4 },
        font: '11px "Berkeley Mono", ui-monospace, monospace',
      };
      const resting = restingLegendIndexes(aligned);
      const barPaths =
        mode === "bar" ? uPlot.paths.bars?.({ size: [0.62, 44] }) : undefined;
      const sync =
        syncKey === undefined
          ? undefined
          : { key: getSyncGroup(syncKey).key, setSeries: false };

      const chart = new uPlot(
        {
          width: Math.max(node.clientWidth, 240),
          height,
          cursor: {
            points: { size: mode === "bar" ? 6 : 8 },
            drag: {
              x: onRangeSelect !== undefined,
              y: false,
              setScale: false,
            },
            ...(sync === undefined ? {} : { sync }),
          },
          legend: {
            show: true,
            live: true,
            markers: {
              width: 0,
              fill: (_plot, idx) =>
                strokes[(idx - 1) % strokes.length] ?? palette.accent,
            },
          },
          hooks: {
            setCursor: [
              (plot) => {
                if (typeof plot.cursor.idx === "number") return;
                plot.setLegend({ idxs: resting }, false);
                plot.cursor.idxs?.fill(null);
              },
            ],
            ...(onRangeSelect === undefined
              ? {}
              : {
                  setSelect: [
                    (plot) => {
                      const { left, width } = plot.select;
                      if (width < 4) return;
                      const fromSec = plot.posToVal(left, "x");
                      const toSec = plot.posToVal(left + width, "x");
                      plot.setSelect(
                        { left: 0, top: 0, width: 0, height: 0 },
                        false,
                      );
                      if (
                        Number.isFinite(fromSec) &&
                        Number.isFinite(toSec) &&
                        toSec > fromSec
                      ) {
                        onRangeSelect({
                          fromMs: Math.round(fromSec * 1000),
                          toMs: Math.round(toSec * 1000),
                        });
                      }
                    },
                  ],
                }),
            ...(threshold === undefined
              ? {}
              : {
                  draw: [
                    (plot) => {
                      drawThresholdOverlay(plot, threshold, palette);
                    },
                  ],
                }),
          },
          scales: { x: { time: true } },
          axes: [
            axis,
            {
              ...axis,
              size: 64,
              values: (_plot, splits) => splits.map((split) => format(split)),
            },
          ],
          series: [
            { value: "{M}/{D} {h}:{mm}{aa}" },
            ...series.map((entry, idx): uPlot.Series => {
              const stroke = strokes[idx % strokes.length] ?? palette.accent;
              return {
                label: entry.name,
                stroke,
                width: mode === "bar" ? 1.5 : 2,
                points: { show: false },
                ...(mode === "stacked-area" || mode === "bar"
                  ? { fill: withAlpha(stroke, mode === "bar" ? 0.45 : 0.16) }
                  : {}),
                ...(barPaths === undefined ? {} : { paths: barPaths }),
                value: (_plot, raw) =>
                  format(Number.isFinite(raw) ? raw : null),
              };
            }),
          ],
        },
        aligned,
        node,
      );

      return attachChartResizeObserver(node, chart, height);
    },
    [
      aligned,
      formatValue,
      hasPoints,
      height,
      mode,
      onRangeSelect,
      resolvedTheme,
      series,
      syncKey,
      threshold,
      unit,
    ],
  );

  if (!hasPoints) {
    return <State kind="empty">{emptyMessage}</State>;
  }

  return (
    <div
      className="ui-metric-chart"
      ref={mount}
      role="img"
      aria-label={label}
      data-theme-chart={resolvedTheme}
      data-chart-mode={mode}
    />
  );
}
