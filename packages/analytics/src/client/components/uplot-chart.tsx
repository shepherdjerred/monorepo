import { useCallback, useMemo, useSyncExternalStore } from "react";
import uPlot from "uplot";
import { State, tokens, type ResolvedTheme } from "@shepherdjerred/console-ui";
import { formatCompact, parseBucketEpochSeconds } from "#client/format.ts";
import { useResolvedTheme } from "#client/theme-context.tsx";

export type ChartDisplayMode = "line" | "bar" | "stacked_bar";

export type TrendChartSeries = {
  readonly label: string;
  readonly values: readonly number[];
};

export type UplotChartProps = {
  readonly buckets: readonly string[];
  readonly series: readonly TrendChartSeries[];
  readonly display?: ChartDisplayMode | undefined;
  readonly height?: number | undefined;
  readonly label: string;
  readonly formatValue?: ((value: number) => string) | undefined;
};

const LIGHT_PALETTE = [
  "#176b4d",
  "#2f6fc0",
  "#bb7700",
  "#8e4ec6",
  "#d1332b",
  "#0d8a8a",
  "#6e6f68",
] as const;

const DARK_PALETTE = [
  "#4cc393",
  "#84b4f0",
  "#f0b84a",
  "#c28ff5",
  "#ff7f76",
  "#52d1d1",
  "#a2a49a",
] as const;

function subscribeToThemeAttribute(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  return () => {
    observer.disconnect();
  };
}

function themeAttribute(): ResolvedTheme | undefined {
  if (!("document" in globalThis)) return;
  const value = document.documentElement.dataset["theme"];
  return value === "light" || value === "dark" ? value : undefined;
}

/**
 * The theme the page is drawn in: the document's `data-theme` (what the
 * console-ui styles follow) when set, else the store's resolved theme. The
 * chart redraws when either changes, so its axes and grid never lag the page.
 */
function useChartTheme(): ResolvedTheme {
  const stored = useResolvedTheme();
  const attribute = useSyncExternalStore(
    subscribeToThemeAttribute,
    themeAttribute,
    themeAttribute,
  );
  return attribute ?? stored;
}

function seriesColor(theme: ResolvedTheme, index: number): string {
  const palette = theme === "dark" ? DARK_PALETTE : LIGHT_PALETTE;
  return palette[index % palette.length] ?? tokens[theme].accent;
}

function hexWithAlpha(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return hex;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${String(r)}, ${String(g)}, ${String(b)}, ${String(alpha)})`;
}

function buildAlignedData(
  buckets: readonly string[],
  series: readonly TrendChartSeries[],
  stacked: boolean,
): uPlot.AlignedData {
  const xs = buckets.map((bucket, index) =>
    parseBucketEpochSeconds(bucket, index),
  );
  if (!stacked) {
    return [
      xs,
      ...series.map((item) => buckets.map((_, idx) => item.values[idx] ?? 0)),
    ];
  }
  const running = buckets.map(() => 0);
  const stackedArrays = series.map((item) =>
    buckets.map((_, idx) => {
      const next = (running[idx] ?? 0) + (item.values[idx] ?? 0);
      running[idx] = next;
      return next;
    }),
  );
  return [xs, ...stackedArrays];
}

function buildUplotSeries(options: {
  readonly series: readonly TrendChartSeries[];
  readonly display: ChartDisplayMode;
  readonly theme: ResolvedTheme;
  readonly formatter: (value: number) => string;
}): uPlot.Series[] {
  const { series, display, theme, formatter } = options;
  const barPaths =
    display === "bar" || display === "stacked_bar"
      ? uPlot.paths.bars?.({ size: [0.64, 48] })
      : undefined;

  return [
    { value: "{YYYY}-{MM}-{DD}" },
    ...series.map((entry, idx): uPlot.Series => {
      const stroke = seriesColor(theme, idx);
      const isBar = display === "bar" || display === "stacked_bar";
      const fillAlpha = theme === "dark" ? 0.34 : 0.24;
      const base: uPlot.Series = {
        label: entry.label,
        stroke,
        width: isBar ? 1.5 : 2,
        points: { show: series.length <= 2 && entry.values.length <= 31 },
        value: (_u, _plotted, _seriesIdx, dataIdx) => {
          if (dataIdx === null) return "—";
          const raw = entry.values[dataIdx];
          return raw === undefined ? "—" : formatter(raw);
        },
      };
      if (isBar) {
        return {
          ...base,
          fill: hexWithAlpha(stroke, fillAlpha),
          ...(barPaths === undefined ? {} : { paths: barPaths }),
        };
      }
      if (series.length === 1) {
        return {
          ...base,
          fill: hexWithAlpha(stroke, theme === "dark" ? 0.14 : 0.1),
        };
      }
      return base;
    }),
  ];
}

/**
 * Responsive uPlot time-series chart themed with `@shepherdjerred/console-ui` tokens.
 * Uses a ref callback + ResizeObserver and safely no-ops during SSR/non-DOM renders.
 */
export function UplotChart({
  buckets,
  series,
  display = "line",
  height = 240,
  label,
  formatValue = formatCompact,
}: UplotChartProps): React.JSX.Element {
  const theme = useChartTheme();
  const isStacked = display === "stacked_bar" && series.length > 1;
  const plotData = useMemo(
    () => buildAlignedData(buckets, series, isStacked),
    [buckets, series, isStacked],
  );

  const mount = useCallback(
    (node: HTMLDivElement | null) => {
      if (
        node === null ||
        !("window" in globalThis) ||
        !("HTMLCanvasElement" in globalThis)
      ) {
        return;
      }
      const themeTokens = tokens[theme];
      const axisStyle: uPlot.Axis = {
        stroke: themeTokens.muted,
        grid: { stroke: themeTokens["line-soft"], width: 1 },
        ticks: { stroke: themeTokens.line, width: 1, size: 4 },
        font: "11px -apple-system, BlinkMacSystemFont, sans-serif",
      };

      const width = Math.max(node.clientWidth, 260);
      const chart = new uPlot(
        {
          width,
          height,
          cursor: {
            drag: { x: false, y: false },
          },
          legend: {
            show: true,
            live: true,
          },
          hooks: {
            // uPlot's legend is a table: make it the console's one table.
            init: [
              (plot) => {
                const legend = plot.root.querySelector(".u-legend");
                legend?.classList.remove("u-inline");
                legend?.classList.add("ui-table");
              },
            ],
          },
          scales: {
            x: { time: true },
            y: {
              range: {
                min: { soft: 0, mode: 1 },
                max: { pad: 0.12, soft: 0, mode: 3 },
              },
            },
          },
          axes: [
            axisStyle,
            {
              ...axisStyle,
              size: 58,
              values: (_u, splits) => splits.map((split) => formatValue(split)),
            },
          ],
          series: buildUplotSeries({
            series,
            display,
            theme,
            formatter: formatValue,
          }),
        },
        plotData,
        node,
      );

      if (typeof ResizeObserver === "undefined") {
        return () => {
          chart.destroy();
        };
      }
      const observer = new ResizeObserver((entries) => {
        const nextWidth = entries[0]?.contentRect.width;
        if (nextWidth !== undefined && nextWidth > 0) {
          chart.setSize({ width: Math.max(nextWidth, 260), height });
        }
      });
      observer.observe(node);
      return () => {
        observer.disconnect();
        chart.destroy();
      };
    },
    [display, formatValue, height, plotData, series, theme],
  );

  if (buckets.length === 0 || series.length === 0) {
    return <State kind="empty">No time-series data for this window.</State>;
  }

  return (
    <div className="an-chart-body">
      <div
        className="an-uplot-host"
        ref={mount}
        role="img"
        aria-label={label}
        data-chart-theme={theme}
        data-chart-display={display}
      />
      <div className="an-chart-fallback">
        {series.map((item) => {
          const total = item.values.reduce((sum, n) => sum + n, 0);
          return (
            <span key={item.label}>
              {item.label}:{" "}
              <strong className="ui-mono">{formatValue(total)}</strong>
            </span>
          );
        })}
      </div>
    </div>
  );
}
