import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import uPlot from "uplot";
import { useColorSchemeVersion } from "#src/markdown/dialog-utils.ts";
import { ChartAccessibleTable, ChartHeader } from "#src/react/chart-chrome.tsx";
import {
  downloadChartImage,
  formatChartValue,
  serializeChartCsv,
  type ChartFormatOptions,
  type ChartSpec,
  type ChartThresholdSpec,
  type ChartVariant,
} from "#src/react/chart-format.ts";
import {
  DonutChartSvg,
  HorizontalBarChartSvg,
  type NormalizedChartSeries,
} from "#src/react/chart-svg.tsx";
import {
  buildAlignedPlotData,
  buildUplotSeriesConfig,
  drawChartThresholds,
  nodeToChartSpec,
  normalizeSpecSeries,
} from "#src/react/chart-uplot.ts";
import {
  resolveChartColor,
  resolveComputedCanvasColor,
} from "#src/react/viz-colors.ts";

const EMPTY_THRESHOLDS: readonly ChartThresholdSpec[] = [];

function computeYScaleRange(
  dataMin: number,
  dataMax: number,
  thresholds: readonly ChartThresholdSpec[],
  includeZero: boolean,
): [number, number] {
  let min = Number.isFinite(dataMin) ? dataMin : 0;
  let max = Number.isFinite(dataMax) ? dataMax : 1;
  for (const t of thresholds) {
    if (t.value < min) min = t.value;
    if (t.value > max) max = t.value;
  }
  if (includeZero && min > 0) min = 0;
  const span = Math.max(1, max - min);
  const topPad = thresholds.length > 0 ? span * 0.14 : span * 0.08;
  const bottomPad = includeZero && min === 0 ? 0 : span * 0.06;
  return [min - bottomPad, max + topPad];
}

function buildUplotOptions(input: {
  readonly container: HTMLElement;
  readonly width: number;
  readonly height: number;
  readonly pointCount: number;
  readonly labels: readonly string[];
  readonly orderedSeries: readonly NormalizedChartSeries[];
  readonly thresholds: readonly ChartThresholdSpec[];
  readonly variant: ChartVariant;
  readonly formatOptions: ChartFormatOptions;
  readonly onHoverChange: (idx: number | null) => void;
}): uPlot.Options {
  const {
    container,
    width,
    height,
    pointCount,
    labels,
    orderedSeries,
    thresholds,
    variant,
    formatOptions,
    onHoverChange,
  } = input;
  const axisStroke = resolveComputedCanvasColor(
    "var(--fg-muted)",
    container,
    "#78716c",
  );
  const gridStroke = resolveComputedCanvasColor(
    "var(--border)",
    container,
    "rgba(128,128,128,0.18)",
  );
  const isBarLike =
    variant === "bar" || variant === "grouped-bar" || variant === "stacked-bar";
  const includeZero =
    isBarLike || variant === "area" || variant === "stacked-area";

  return {
    width,
    height,
    scales: {
      x: {
        time: false,
        ...(isBarLike
          ? { range: [-0.5, Math.max(0.5, pointCount - 0.5)] }
          : {}),
      },
      y: {
        range: (_u, dataMin, dataMax) =>
          computeYScaleRange(dataMin, dataMax, thresholds, includeZero),
      },
    },
    legend: { show: false },
    hooks: {
      setCursor: [
        (u) => {
          const idx = u.cursor.idx;
          onHoverChange(typeof idx === "number" ? idx : null);
        },
      ],
      draw: [
        (u) => {
          drawChartThresholds(u, thresholds, container);
        },
      ],
    },
    axes: [
      {
        font: '11px "Inter", -apple-system, BlinkMacSystemFont, sans-serif',
        splits: () => {
          const step = pointCount > 10 ? Math.ceil(pointCount / 8) : 1;
          const ticks: number[] = [];
          for (let i = 0; i < pointCount; i += step) ticks.push(i);
          return ticks;
        },
        values: (_self, splits) =>
          splits.map((val) => labels[Math.round(val)] ?? String(val)),
        stroke: axisStroke,
        grid: { stroke: gridStroke, width: 1 },
        ticks: { stroke: gridStroke, width: 1 },
      },
      {
        font: '11px "Inter", -apple-system, BlinkMacSystemFont, sans-serif',
        size: 62,
        values: (_self, splits) =>
          splits.map((val) =>
            formatChartValue(val, { ...formatOptions, compact: true }),
          ),
        stroke: axisStroke,
        grid: { stroke: gridStroke, width: 1 },
        ticks: { stroke: gridStroke, width: 1 },
      },
    ],
    series: [
      { label: "Index" },
      ...orderedSeries.map((series, idx) =>
        buildUplotSeriesConfig({
          name: series.name,
          color: resolveChartColor(
            series.rawColor,
            container,
            series.fallbackHex,
          ),
          variant,
          index: idx,
          total: orderedSeries.length,
        }),
      ),
    ],
  };
}

function useUplotChart(input: {
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly isSvgVariant: boolean;
  readonly isStacked: boolean;
  readonly labels: readonly string[];
  readonly parsedSeries: readonly NormalizedChartSeries[];
  readonly thresholds: readonly ChartThresholdSpec[];
  readonly variant: ChartVariant;
  readonly height: number;
  readonly formatOptions: ChartFormatOptions;
  readonly schemeVersion: number;
  readonly onHoverChange: (idx: number | null) => void;
}): void {
  const {
    hostRef,
    isSvgVariant,
    isStacked,
    labels,
    parsedSeries,
    thresholds,
    variant,
    height,
    formatOptions,
    schemeVersion,
    onHoverChange,
  } = input;

  useEffect(() => {
    const container = hostRef.current;
    if (isSvgVariant || container === null || parsedSeries.length === 0) return;

    const pointCount = Math.max(
      labels.length,
      ...parsedSeries.map((item) => item.values.length),
    );
    if (pointCount === 0) return;

    const data = buildAlignedPlotData(pointCount, parsedSeries, isStacked);
    const orderedSeries = isStacked ? parsedSeries.toReversed() : parsedSeries;
    const initialWidth = Math.max(
      240,
      Math.floor(container.clientWidth) || 420,
    );

    const plot = new uPlot(
      buildUplotOptions({
        container,
        width: initialWidth,
        height,
        pointCount,
        labels,
        orderedSeries,
        thresholds,
        variant,
        formatOptions,
        onHoverChange,
      }),
      data,
      container,
    );

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            const width = Math.floor(entries[0]?.contentRect.width ?? 0);
            if (width >= 200) plot.setSize({ width, height });
          });
    observer?.observe(container);

    return () => {
      observer?.disconnect();
      plot.destroy();
    };
  }, [
    hostRef,
    isSvgVariant,
    isStacked,
    labels,
    parsedSeries,
    thresholds,
    variant,
    height,
    formatOptions,
    schemeVersion,
    onHoverChange,
  ]);
}

export function ChartRenderer({
  spec,
  extraAction,
}: {
  readonly spec: ChartSpec;
  readonly extraAction?: ReactNode;
}): ReactNode {
  const hostRef = useRef<HTMLDivElement>(null);
  const figureRef = useRef<HTMLElement>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [copiedCsv, setCopiedCsv] = useState(false);
  const schemeVersion = useColorSchemeVersion();

  const title = spec.title ?? "";
  const variant = spec.variant;
  const height = Math.min(460, Math.max(160, spec.height ?? 230));
  const isSvgVariant =
    variant === "donut" || variant === "pie" || variant === "horizontal-bar";
  const isStacked = variant === "stacked-area" || variant === "stacked-bar";

  const formatOptions = useMemo<ChartFormatOptions>(
    () => ({
      unit: spec.unit,
      currencyCode: spec.currencyCode,
      suffix: spec.suffix,
      decimals: spec.decimals,
    }),
    [spec.unit, spec.currencyCode, spec.suffix, spec.decimals],
  );

  const parsedSeries = useMemo(() => normalizeSpecSeries(spec), [spec]);
  const labels = spec.labels;
  const thresholds = useMemo(
    () => spec.thresholds ?? EMPTY_THRESHOLDS,
    [spec.thresholds],
  );

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  useUplotChart({
    hostRef,
    isSvgVariant,
    isStacked,
    labels,
    parsedSeries,
    thresholds,
    variant,
    height,
    formatOptions,
    schemeVersion,
    onHoverChange: setHoverIdx,
  });

  const activeLabel =
    hoverIdx === null ? null : (labels[hoverIdx] ?? String(hoverIdx + 1));

  const handleCopyCsv = async () => {
    const csv = serializeChartCsv(labels, parsedSeries);
    if (csv === "") return;
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    try {
      await navigator.clipboard.writeText(csv);
      setCopiedCsv(true);
      copyTimerRef.current = setTimeout(() => {
        setCopiedCsv(false);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      setCopiedCsv(false);
    }
  };

  return (
    <figure ref={figureRef} className="iris-ui-chart">
      <ChartHeader
        title={title}
        isSvgVariant={isSvgVariant}
        copiedCsv={copiedCsv}
        activeLabel={activeLabel}
        hoverIdx={hoverIdx}
        parsedSeries={parsedSeries}
        formatOptions={formatOptions}
        extraAction={extraAction}
        onCopyCsv={() => {
          void handleCopyCsv();
        }}
        onDownload={() => {
          downloadChartImage(figureRef.current, title || "chart");
        }}
      />

      {variant === "donut" || variant === "pie" ? (
        <DonutChartSvg
          labels={labels}
          series={parsedSeries}
          donut={variant === "donut"}
          formatOptions={formatOptions}
        />
      ) : variant === "horizontal-bar" ? (
        <HorizontalBarChartSvg
          labels={labels}
          series={parsedSeries}
          formatOptions={formatOptions}
        />
      ) : (
        <div ref={hostRef} className="iris-ui-chart-canvas" />
      )}

      <ChartAccessibleTable
        title={title}
        labels={labels}
        parsedSeries={parsedSeries}
        formatOptions={formatOptions}
      />
    </figure>
  );
}

export function ChartWidget({ node }: { readonly node: UiNode }): ReactNode {
  const spec = useMemo(() => nodeToChartSpec(node), [node]);
  return <ChartRenderer spec={spec} />;
}
