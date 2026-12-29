import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";
import { useEffect, useMemo, useRef, useState } from "react";
import uPlot from "uplot";
import {
  propNumber,
  propRecordArray,
  propString,
  propStringArray,
} from "#src/react/node-props.ts";
import {
  canvasColorWithAlpha,
  resolveChartColor,
  resolveComputedCanvasColor,
  resolveVizColor,
} from "#src/react/viz-colors.ts";

const DEFAULT_SERIES_TOKENS = ["blue", "emerald", "amber", "violet", "rose"];
const FALLBACK_HEX = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#e11d48"];

function useColorSchemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (
      typeof document === "undefined" ||
      typeof globalThis.matchMedia !== "function"
    ) {
      return;
    }
    const bump = () => {
      setVersion((v) => v + 1);
    };
    const media = globalThis.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", bump);
    const meta = document.querySelector('meta[name="color-scheme"]');
    const observer =
      meta === null || typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(bump);
    if (meta !== null) {
      observer?.observe(meta, {
        attributes: true,
        attributeFilter: ["content"],
      });
    }
    return () => {
      media.removeEventListener("change", bump);
      observer?.disconnect();
    };
  }, []);
  return version;
}

function buildSeriesConfig(input: {
  readonly name: string;
  readonly color: string;
  readonly variant: string;
}): uPlot.Series {
  const { name, color, variant } = input;
  if (variant === "bar") {
    const barPaths = uPlot.paths.bars?.({ size: [0.65, 64] });
    return {
      label: name,
      stroke: color,
      fill: canvasColorWithAlpha(color, 0.24),
      width: 1.5,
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
  if (variant === "area") {
    return {
      label: name,
      stroke: color,
      fill: canvasColorWithAlpha(color, 0.16),
      width: 2,
    };
  }
  return {
    label: name,
    stroke: color,
    width: 2.25,
    points: { show: true, size: 5, fill: color, stroke: color },
  };
}

export function ChartWidget({ node }: { readonly node: UiNode }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const title = propString(node.props, "title");
  const variant = propString(node.props, "variant", "line").toLowerCase();
  const height = Math.min(
    420,
    Math.max(160, propNumber(node.props, "height", 220)),
  );
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const schemeVersion = useColorSchemeVersion();

  const chartModel = useMemo(() => {
    const labels = propStringArray(node.props, "labels");
    const rawSeries = propRecordArray(node.props, "series");
    const parsedSeries = rawSeries.map((entry, idx) => {
      const rawVals = entry["values"];
      const values = Array.isArray(rawVals)
        ? rawVals.map((val) => (typeof val === "number" ? val : 0))
        : [];
      const colorProp = propString(entry, "color");
      return {
        name: propString(entry, "name", `Series ${String(idx + 1)}`),
        rawColor:
          colorProp === ""
            ? (DEFAULT_SERIES_TOKENS[idx % DEFAULT_SERIES_TOKENS.length] ??
              "blue")
            : colorProp,
        fallbackHex: FALLBACK_HEX[idx % FALLBACK_HEX.length] ?? "#2563eb",
        values,
      };
    });
    return { labels, parsedSeries };
  }, [node.props]);

  useEffect(() => {
    const container = hostRef.current;
    const { labels, parsedSeries } = chartModel;
    if (container === null || parsedSeries.length === 0) return;

    const pointCount = Math.max(
      labels.length,
      ...parsedSeries.map((item) => item.values.length),
    );
    if (pointCount === 0) return;

    const xValues = Array.from({ length: pointCount }, (_, idx) => idx);
    const data: uPlot.AlignedData = [
      xValues,
      ...parsedSeries.map((series) =>
        xValues.map((idx) => series.values[idx] ?? 0),
      ),
    ];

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
    const initialWidth = Math.max(
      240,
      Math.floor(container.clientWidth) || 420,
    );

    const plot = new uPlot(
      {
        width: initialWidth,
        height,
        scales: { x: { time: false } },
        legend: { show: false },
        hooks: {
          setCursor: [
            (u) => {
              const idx = u.cursor.idx;
              setHoverIdx(typeof idx === "number" ? idx : null);
            },
          ],
        },
        axes: [
          {
            values: (_self, splits) =>
              splits.map((val) => labels[Math.round(val)] ?? String(val)),
            stroke: axisStroke,
            grid: { stroke: gridStroke, width: 1 },
            ticks: { stroke: gridStroke, width: 1 },
          },
          {
            stroke: axisStroke,
            grid: { stroke: gridStroke, width: 1 },
            ticks: { stroke: gridStroke, width: 1 },
          },
        ],
        series: [
          { label: "Index" },
          ...parsedSeries.map((series) =>
            buildSeriesConfig({
              name: series.name,
              color: resolveChartColor(
                series.rawColor,
                container,
                series.fallbackHex,
              ),
              variant,
            }),
          ),
        ],
      },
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
  }, [chartModel, variant, height, schemeVersion]);

  const activeLabel =
    hoverIdx === null
      ? null
      : (chartModel.labels[hoverIdx] ?? String(hoverIdx));

  return (
    <figure className="iris-ui-chart">
      <div className="iris-ui-chart-header">
        {title === "" ? (
          <span />
        ) : (
          <figcaption className="iris-ui-chart-title">{title}</figcaption>
        )}
        <div className="iris-ui-chart-readout" aria-live="polite">
          {activeLabel === null ? null : (
            <span className="iris-ui-chart-readout-x">{activeLabel}</span>
          )}
          {chartModel.parsedSeries.map((series) => {
            const val =
              hoverIdx === null
                ? series.values.at(-1)
                : series.values[hoverIdx];
            const dotColor =
              resolveVizColor(series.rawColor) ?? series.fallbackHex;
            return (
              <span key={series.name} className="iris-ui-chart-series-chip">
                <span
                  className="iris-ui-chart-dot"
                  style={{ background: dotColor }}
                />
                <span>{series.name}</span>
                {val === undefined ? null : <strong>{val}</strong>}
              </span>
            );
          })}
        </div>
      </div>
      <div ref={hostRef} className="iris-ui-chart-canvas" />
      {chartModel.parsedSeries.length > 0 ? (
        <details className="iris-ui-chart-table-disclosure">
          <summary>Accessible data table</summary>
          <div
            className="iris-table-scroll"
            role="region"
            aria-label={title || "Chart data"}
            tabIndex={0}
          >
            <table className="iris-md-table">
              <thead>
                <tr>
                  <th scope="col">Label</th>
                  {chartModel.parsedSeries.map((series) => (
                    <th key={series.name} scope="col">
                      {series.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {chartModel.labels.map((label, idx) => (
                  <tr key={`${label}-${String(idx)}`}>
                    <th scope="row">{label}</th>
                    {chartModel.parsedSeries.map((series) => (
                      <td key={series.name}>{series.values[idx] ?? "—"}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </figure>
  );
}
