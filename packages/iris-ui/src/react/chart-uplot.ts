import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";
import uPlot from "uplot";
import {
  CHART_UNITS,
  CHART_VARIANTS,
  DEFAULT_FALLBACK_HEX,
  DEFAULT_SERIES_TOKENS,
  type ChartSpec,
  type ChartThresholdSpec,
  type ChartUnit,
  type ChartVariant,
} from "#src/react/chart-format.ts";
import type { NormalizedChartSeries } from "#src/react/chart-svg.tsx";
import {
  propNumber,
  propRecordArray,
  propString,
  propStringArray,
} from "#src/react/node-props.ts";
import {
  canvasColorWithAlpha,
  resolveChartColor,
} from "#src/react/viz-colors.ts";

function makeGroupedBarPaths(
  groupIndex: number,
  groupCount: number,
): uPlot.Series.PathBuilder {
  return (u, seriesIdx, idx0, idx1) => {
    const xData = u.data[0];
    const yData = u.data[seriesIdx];
    if (yData === undefined) return null;
    const stroke = new Path2D();
    const fill = new Path2D();
    const count = Math.max(1, xData.length);
    const slotW = Math.max(8, u.bbox.width / count);
    const clusterW = Math.min(slotW * 0.76, groupCount * 28);
    const barW = Math.max(
      3,
      (clusterW - Math.max(0, groupCount - 1) * 2) / groupCount,
    );
    const zeroY = Math.min(
      u.bbox.top + u.bbox.height,
      Math.max(u.bbox.top, u.valToPos(0, "y", true)),
    );

    for (let i = idx0; i <= idx1; i += 1) {
      const xv = xData[i];
      const yv = yData[i];
      if (xv === undefined || yv === null || yv === undefined) continue;
      const cx = u.valToPos(xv, "x", true);
      const yPos = u.valToPos(yv, "y", true);
      const left = cx - clusterW / 2 + groupIndex * (barW + 2);
      const top = Math.min(yPos, zeroY);
      const h = Math.max(1, Math.abs(zeroY - yPos));
      stroke.rect(left, top, barW, h);
      fill.rect(left, top, barW, h);
    }
    return { stroke, fill };
  };
}

export function buildUplotSeriesConfig(input: {
  readonly name: string;
  readonly color: string;
  readonly variant: ChartVariant;
  readonly index: number;
  readonly total: number;
}): uPlot.Series {
  const { name, color, variant, index, total } = input;
  if (variant === "grouped-bar" && total > 1) {
    return {
      label: name,
      stroke: color,
      fill: canvasColorWithAlpha(color, 0.82),
      width: 1,
      points: { show: false },
      paths: makeGroupedBarPaths(index, total),
    };
  }
  if (
    variant === "bar" ||
    variant === "stacked-bar" ||
    variant === "grouped-bar"
  ) {
    const barPaths = uPlot.paths.bars?.({ size: [0.62, 60] });
    return {
      label: name,
      stroke: color,
      fill: canvasColorWithAlpha(
        color,
        variant === "stacked-bar" ? 0.84 : 0.78,
      ),
      width: 1,
      points: { show: false },
      ...(barPaths === undefined ? {} : { paths: barPaths }),
    };
  }
  if (variant === "scatter") {
    return {
      label: name,
      stroke: color,
      fill: color,
      paths: () => null,
      points: { show: true, size: 7, fill: color, stroke: color },
    };
  }
  if (variant === "area" || variant === "stacked-area") {
    return {
      label: name,
      stroke: color,
      fill: canvasColorWithAlpha(
        color,
        variant === "stacked-area" ? 0.28 : 0.16,
      ),
      width: 2,
      points: { show: variant === "area", size: 4, fill: color, stroke: color },
    };
  }
  return {
    label: name,
    stroke: color,
    width: 2.25,
    points: { show: true, size: 5, fill: color, stroke: color },
  };
}

export function drawChartThresholds(
  plot: uPlot,
  thresholds: readonly ChartThresholdSpec[],
  container: HTMLElement,
): void {
  if (thresholds.length === 0) return;
  const ratio = uPlot.pxRatio || 1;
  const { ctx, bbox } = plot;
  ctx.save();
  ctx.beginPath();
  ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
  ctx.clip();

  for (const threshold of thresholds) {
    const rawY = plot.valToPos(threshold.value, "y", true);
    if (!Number.isFinite(rawY)) continue;
    const lineY = Math.round(rawY) + 0.5;
    const stroke = resolveChartColor(
      threshold.color ?? "accent",
      container,
      "#a64b2a",
    );
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1, Math.round(1.25 * ratio));
    ctx.setLineDash([Math.round(5 * ratio), Math.round(4 * ratio)]);
    ctx.beginPath();
    ctx.moveTo(bbox.left, lineY);
    ctx.lineTo(bbox.left + bbox.width, lineY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = stroke;
    ctx.font = `600 ${String(Math.round(11 * ratio))}px "Inter", -apple-system, BlinkMacSystemFont, sans-serif`;
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(
      threshold.label,
      bbox.left + bbox.width - 6 * ratio,
      lineY - 4 * ratio,
    );
  }
  ctx.restore();
}

export function buildAlignedPlotData(
  pointCount: number,
  parsedSeries: readonly NormalizedChartSeries[],
  stacked: boolean,
): uPlot.AlignedData {
  const xValues = Array.from({ length: pointCount }, (_, idx) => idx);
  if (!stacked) {
    return [
      xValues,
      ...parsedSeries.map((series) =>
        xValues.map((idx) => series.values[idx] ?? null),
      ),
    ];
  }
  const cumulative = Array.from<number>({ length: pointCount }).fill(0);
  const stackedArrays = parsedSeries.map((series) =>
    xValues.map((idx) => {
      const val = series.values[idx] ?? 0;
      cumulative[idx] = (cumulative[idx] ?? 0) + val;
      return cumulative[idx] ?? 0;
    }),
  );
  return [xValues, ...stackedArrays.toReversed()];
}

export function normalizeSpecSeries(
  spec: ChartSpec,
): readonly NormalizedChartSeries[] {
  return spec.series.map((entry, idx) => ({
    name: entry.name,
    rawColor:
      entry.color !== undefined && entry.color !== ""
        ? entry.color
        : (DEFAULT_SERIES_TOKENS[idx % DEFAULT_SERIES_TOKENS.length] ?? "blue"),
    fallbackHex:
      DEFAULT_FALLBACK_HEX[idx % DEFAULT_FALLBACK_HEX.length] ?? "#2563eb",
    values: entry.values,
  }));
}

function resolveVariant(raw: string): ChartVariant {
  const lower = raw.toLowerCase();
  return CHART_VARIANTS.find((v) => v === lower) ?? "line";
}

function resolveUnit(raw: string): ChartUnit {
  const lower = raw.toLowerCase();
  return CHART_UNITS.find((u) => u === lower) ?? "number";
}

export function nodeToChartSpec(node: UiNode): ChartSpec {
  const rawSeries = propRecordArray(node.props, "series");
  const rawThresholds = propRecordArray(node.props, "thresholds");
  const suffix = propString(node.props, "suffix");
  const currencyCode = propString(node.props, "currencyCode");
  const rawDecimals = node.props["decimals"];
  const decimals =
    typeof rawDecimals === "number" && Number.isInteger(rawDecimals)
      ? Math.min(4, Math.max(0, rawDecimals))
      : undefined;

  return {
    title: propString(node.props, "title") || undefined,
    variant: resolveVariant(propString(node.props, "variant", "line")),
    height: Math.min(460, Math.max(160, propNumber(node.props, "height", 230))),
    unit: resolveUnit(propString(node.props, "unit", "number")),
    ...(currencyCode.length === 3 ? { currencyCode } : {}),
    ...(suffix === "" ? {} : { suffix }),
    ...(decimals === undefined ? {} : { decimals }),
    labels: [...propStringArray(node.props, "labels")],
    series: rawSeries.map((entry, idx) => {
      const rawVals = entry["values"];
      const values = Array.isArray(rawVals)
        ? rawVals.map((v) => (typeof v === "number" ? v : null))
        : [];
      const color = propString(entry, "color");
      return {
        name: propString(entry, "name", `Series ${String(idx + 1)}`),
        values,
        ...(color === "" ? {} : { color }),
      };
    }),
    ...(rawThresholds.length === 0
      ? {}
      : {
          thresholds: rawThresholds.flatMap((t) => {
            const val = t["value"];
            const label = propString(t, "label");
            if (typeof val !== "number" || label === "") return [];
            const color = propString(t, "color");
            return [{ value: val, label, ...(color === "" ? {} : { color }) }];
          }),
        }),
  };
}
