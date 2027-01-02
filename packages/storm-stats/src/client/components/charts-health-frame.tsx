import { useMemo, useState, type ReactNode } from "react";
import type { ServerHealthSamplePoint } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  buildSeriesCoords,
  computeTimeScaledX,
  downsampleHealthPoints,
  healthSeriesPolyline,
  pickTimeTickIndices,
} from "./charts-health-series.ts";
import { tickAnchor, useChartWidth } from "./chart-layout.ts";
import { useHealthCursor } from "./charts-health-cursor.ts";

const SVG_HEIGHT = 220;
const PAD_LEFT = 48;
const PAD_RIGHT = 52;
const PAD_TOP = 16;
const PAD_BOTTOM = 28;
const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;
const AXIS_FONT_SIZE = 11;
const SAMPLE_PAGE_SIZE = 24;

export const SERIES_PRIMARY = "var(--accent)";
export const SERIES_SECONDARY = "var(--text-emphasized)";
export const SERIES_TERTIARY = "var(--group-irregular-fg)";
const Y_GRID_RATIOS = [0, 0.5, 1] as const;

const PACIFIC_TICK_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatAxisTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed)
    ? iso
    : PACIFIC_TICK_FORMAT.format(new Date(parsed));
}

export type LineSeriesConfig = {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly axis: "left" | "right";
  readonly dashed?: boolean;
  /** Hold each value until the next sample instead of drawing a diagonal. */
  readonly step?: boolean;
  readonly available?: (point: ServerHealthSamplePoint) => boolean;
  readonly getValue: (point: ServerHealthSamplePoint) => number;
};

type PreparedSeries = {
  readonly config: LineSeriesConfig;
  readonly coords: readonly { readonly x: number; readonly y: number }[];
  readonly polylinePoints: string;
};

type HealthLineChartFrameProps = {
  readonly points: readonly ServerHealthSamplePoint[];
  readonly caption: string;
  readonly emptyMessage: string;
  readonly series: readonly LineSeriesConfig[];
  readonly leftMin?: number;
  readonly leftMax: number;
  readonly rightMin?: number;
  readonly rightMax: number;
  readonly formatLeftTick: (ratio: number) => string;
  readonly formatRightTick: (ratio: number) => string;
  readonly renderReadout: (point: ServerHealthSamplePoint) => ReactNode;
  readonly renderTable: (
    recentPoints: readonly ServerHealthSamplePoint[],
  ) => ReactNode;
};

export function HealthLineChartFrame({
  points,
  caption,
  emptyMessage,
  series,
  leftMin = 0,
  leftMax,
  rightMin = 0,
  rightMax,
  formatLeftTick,
  formatRightTick,
  renderReadout,
  renderTable,
}: HealthLineChartFrameProps) {
  const [page, setPage] = useState(0);
  const [wrapRef, svgWidth] = useChartWidth();

  const plotWidth = Math.max(1, svgWidth - PAD_LEFT - PAD_RIGHT);
  const { selected, x, pointer, keyDown } = useHealthCursor(
    points,
    PAD_LEFT,
    plotWidth,
  );

  const plottedPoints = useMemo(
    () =>
      downsampleHealthPoints(
        points,
        series.map((item) => item.getValue),
      ),
    [points, series],
  );

  const xCoords = useMemo(
    () => computeTimeScaledX(plottedPoints, PAD_LEFT, plotWidth),
    [plottedPoints, plotWidth],
  );

  const tickIndices = useMemo(
    () => pickTimeTickIndices(xCoords, PAD_LEFT, plotWidth),
    [xCoords, plotWidth],
  );

  const preparedSeries: readonly PreparedSeries[] = useMemo(
    () =>
      series.map((config) => {
        const coords = buildSeriesCoords(
          plottedPoints,
          xCoords,
          config.getValue,
          {
            min: config.axis === "left" ? leftMin : rightMin,
            max: config.axis === "left" ? leftMax : rightMax,
            x: PAD_LEFT,
            y: PAD_TOP,
            height: PLOT_HEIGHT,
          },
        ).filter((_, index) => {
          const point = plottedPoints[index];
          return point !== undefined && config.available?.(point) !== false;
        });
        return {
          config,
          coords,
          polylinePoints: healthSeriesPolyline(coords, config.step === true),
        };
      }),
    [plottedPoints, xCoords, series, leftMin, leftMax, rightMin, rightMax],
  );

  if (plottedPoints.length === 0) {
    return <p className="panel-subtitle">{emptyMessage}</p>;
  }

  const totalPages = Math.max(1, Math.ceil(points.length / SAMPLE_PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const pageEnd = points.length - safePage * SAMPLE_PAGE_SIZE;
  const pageStart = Math.max(0, pageEnd - SAMPLE_PAGE_SIZE);
  const pageSlice = points.slice(pageStart, pageEnd).reverse();

  return (
    <figure className="chart-figure">
      <figcaption>
        <span>{caption}</span>
        <span className="chart-legend">
          {series.map((item) => (
            <span key={item.key} className="legend-item">
              <span
                className="legend-swatch"
                style={{ background: item.color }}
              />
              {item.label}
            </span>
          ))}
        </span>
      </figcaption>

      {selected === undefined ? null : (
        <div className="chart-readout" aria-live="polite">
          {renderReadout(selected)}
        </div>
      )}

      <div
        className="chart-svg-wrap"
        ref={wrapRef}
        role="region"
        tabIndex={0}
        aria-label={`${caption}. Use Left, Right, Home or End to inspect samples, Enter to pin and Escape to clear.`}
        onKeyDown={keyDown}
      >
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${String(svgWidth)} ${String(SVG_HEIGHT)}`}
          className="chart-svg"
        >
          {Y_GRID_RATIOS.map((ratio) => {
            const y = PAD_TOP + PLOT_HEIGHT * (1 - ratio);
            return (
              <g key={ratio}>
                <line
                  x1={PAD_LEFT}
                  x2={svgWidth - PAD_RIGHT}
                  y1={y}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray={ratio === 0 ? undefined : "3 3"}
                />
                <text
                  x={PAD_LEFT - 6}
                  y={y + 4}
                  textAnchor="end"
                  fontSize={AXIS_FONT_SIZE}
                  fill="var(--text-muted)"
                >
                  {formatLeftTick(ratio)}
                </text>
                <text
                  x={svgWidth - PAD_RIGHT + 6}
                  y={y + 4}
                  textAnchor="start"
                  fontSize={AXIS_FONT_SIZE}
                  fill="var(--text-muted)"
                >
                  {formatRightTick(ratio)}
                </text>
              </g>
            );
          })}

          <line
            x1={x}
            x2={x}
            y1={PAD_TOP}
            y2={PAD_TOP + PLOT_HEIGHT}
            stroke="var(--text-muted)"
            strokeDasharray="3 3"
          />
          {preparedSeries.map(({ config, coords, polylinePoints }) => {
            const activeCoord =
              selected === undefined || config.available?.(selected) === false
                ? undefined
                : buildSeriesCoords([selected], [x], config.getValue, {
                    min: config.axis === "left" ? leftMin : rightMin,
                    max: config.axis === "left" ? leftMax : rightMax,
                    x,
                    y: PAD_TOP,
                    height: PLOT_HEIGHT,
                  })[0];
            return (
              <g key={config.key}>
                {coords.length > 1 ? (
                  <polyline
                    points={polylinePoints}
                    fill="none"
                    stroke={config.color}
                    strokeWidth={config.axis === "left" ? 2.2 : 1.9}
                    strokeDasharray={config.dashed === true ? "5 3" : undefined}
                  />
                ) : null}
                {activeCoord === undefined ? null : (
                  <circle
                    cx={activeCoord.x}
                    cy={activeCoord.y}
                    r={3.5}
                    fill={config.color}
                    stroke="var(--bg-panel)"
                    strokeWidth={1.5}
                  />
                )}
              </g>
            );
          })}

          {tickIndices.map((tickIdx) => {
            const point = plottedPoints[tickIdx];
            const tickX = xCoords[tickIdx];
            if (point === undefined || tickX === undefined) {
              return null;
            }
            return (
              <text
                key={`${String(tickIdx)}-${point.capturedAt}`}
                x={tickX}
                y={SVG_HEIGHT - 8}
                textAnchor={tickAnchor(tickIdx, plottedPoints.length)}
                fontSize={AXIS_FONT_SIZE}
                fill="var(--text-muted)"
              >
                {formatAxisTimestamp(point.capturedAt)}
              </text>
            );
          })}

          <rect
            x={PAD_LEFT}
            y={PAD_TOP}
            width={plotWidth}
            height={PLOT_HEIGHT}
            fill="transparent"
            onPointerMove={pointer}
            onPointerUp={pointer}
          />
        </svg>
      </div>

      <details className="session-disclosure">
        <summary>
          <span className="panel-subtitle">
            View sampled readings ({formatInt(pageSlice.length)} shown of{" "}
            {formatCount(points.length, "sample")})
          </span>
        </summary>
        <div className="stack-sm" style={{ padding: "0.65rem" }}>
          {totalPages > 1 ? (
            <div className="panel-header">
              <span className="panel-subtitle">
                Page {formatInt(safePage + 1)} of {formatInt(totalPages)}{" "}
                (newest first)
              </span>
              <div className="action-row">
                <button
                  type="button"
                  className="btn"
                  disabled={safePage === 0}
                  onClick={() => {
                    setPage((prev) => Math.max(0, prev - 1));
                  }}
                >
                  Newer
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={safePage >= totalPages - 1}
                  onClick={() => {
                    setPage((prev) => Math.min(totalPages - 1, prev + 1));
                  }}
                >
                  Older
                </button>
              </div>
            </div>
          ) : null}
          {renderTable(pageSlice)}
        </div>
      </details>
    </figure>
  );
}
