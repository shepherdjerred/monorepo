import { useState, type ReactNode } from "react";
import type { ServerHealthSamplePoint } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  formatCount,
  formatDateTime,
  formatDecimal,
  formatInt,
} from "@shepherdjerred/storm-stats/client/format.ts";
import { tickAnchor, useChartWidth } from "./charts-line.tsx";
import { ResponsiveTable } from "./sortable-table.tsx";

const SVG_HEIGHT = 220;
const PAD_LEFT = 48;
const PAD_RIGHT = 52;
const PAD_TOP = 16;
const PAD_BOTTOM = 28;
const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;
const AXIS_FONT_SIZE = 12;

const SERIES_PRIMARY = "var(--accent)";
const SERIES_SECONDARY = "var(--text-emphasized)";
const SERIES_TERTIARY = "var(--group-irregular-fg)";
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

type LineSeriesConfig = {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly axis: "left" | "right";
  readonly dashed?: boolean;
  readonly getValue: (point: ServerHealthSamplePoint) => number;
};

function buildPolylinePoints(
  points: readonly ServerHealthSamplePoint[],
  getValue: (point: ServerHealthSamplePoint) => number,
  maxValue: number,
  stepX: number,
): readonly { readonly x: number; readonly y: number }[] {
  const denom = Math.max(0.001, maxValue);
  return points.map((point, index) => ({
    x: points.length === 1 ? PAD_LEFT + stepX / 2 : PAD_LEFT + index * stepX,
    y:
      PAD_TOP +
      PLOT_HEIGHT * (1 - Math.min(1, Math.max(0, getValue(point) / denom))),
  }));
}

function HealthLineChartFrame({
  points,
  caption,
  emptyMessage,
  series,
  leftMax,
  rightMax,
  formatLeftTick,
  formatRightTick,
  renderReadout,
  renderTable,
}: {
  readonly points: readonly ServerHealthSamplePoint[];
  readonly caption: string;
  readonly emptyMessage: string;
  readonly series: readonly LineSeriesConfig[];
  readonly leftMax: number;
  readonly rightMax: number;
  readonly formatLeftTick: (ratio: number) => string;
  readonly formatRightTick: (ratio: number) => string;
  readonly renderReadout: (point: ServerHealthSamplePoint) => ReactNode;
  readonly renderTable: (
    recentPoints: readonly ServerHealthSamplePoint[],
  ) => ReactNode;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [wrapRef, svgWidth] = useChartWidth();

  if (points.length === 0) {
    return <p className="panel-subtitle">{emptyMessage}</p>;
  }

  const lastPoint = points.at(-1);
  const selected =
    activeIndex === null ? lastPoint : (points[activeIndex] ?? lastPoint);
  const selectedIndex =
    activeIndex === null
      ? points.length - 1
      : Math.min(points.length - 1, activeIndex);
  const plotWidth = svgWidth - PAD_LEFT - PAD_RIGHT;
  const stepX = points.length > 1 ? plotWidth / (points.length - 1) : plotWidth;
  const recentSlice = points.slice(-24).reverse();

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
        <div className="chart-readout">{renderReadout(selected)}</div>
      )}

      <div className="chart-svg-wrap" ref={wrapRef}>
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

          {series.map((item) => {
            const coords = buildPolylinePoints(
              points,
              item.getValue,
              item.axis === "left" ? leftMax : rightMax,
              stepX,
            );
            const activeCoord = coords[selectedIndex];
            return (
              <g key={item.key}>
                {coords.length > 1 ? (
                  <polyline
                    points={coords
                      .map(
                        (coord) =>
                          `${coord.x.toFixed(1)},${coord.y.toFixed(1)}`,
                      )
                      .join(" ")}
                    fill="none"
                    stroke={item.color}
                    strokeWidth={item.axis === "left" ? 2.2 : 1.9}
                    strokeDasharray={item.dashed === true ? "5 3" : undefined}
                  />
                ) : null}
                {activeCoord === undefined ? null : (
                  <circle
                    cx={activeCoord.x}
                    cy={activeCoord.y}
                    r={3.5}
                    fill={item.color}
                    stroke="var(--bg-panel)"
                    strokeWidth={1.5}
                  />
                )}
              </g>
            );
          })}

          {points.map((point, index) => {
            const slotW = plotWidth / points.length;
            const showTick =
              index === 0 ||
              index === points.length - 1 ||
              (points.length > 2 && index === Math.floor(points.length / 2));
            const tickX =
              points.length === 1
                ? PAD_LEFT + plotWidth / 2
                : PAD_LEFT + index * stepX;

            return (
              <g
                key={point.capturedAt}
                onMouseEnter={() => {
                  setActiveIndex(index);
                }}
              >
                <rect
                  x={PAD_LEFT + index * slotW}
                  y={PAD_TOP}
                  width={slotW}
                  height={PLOT_HEIGHT}
                  fill="transparent"
                />
                {showTick ? (
                  <text
                    x={tickX}
                    y={SVG_HEIGHT - 8}
                    textAnchor={tickAnchor(index, points.length)}
                    fontSize={AXIS_FONT_SIZE}
                    fill="var(--text-muted)"
                  >
                    {formatAxisTimestamp(point.capturedAt)}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      <details className="session-disclosure">
        <summary>
          <span className="panel-subtitle">
            View sampled readings (latest {formatInt(recentSlice.length)} of{" "}
            {formatCount(points.length, "sample")})
          </span>
        </summary>
        <div style={{ padding: "0.65rem" }}>{renderTable(recentSlice)}</div>
      </details>
    </figure>
  );
}

const TPS_MSPT_SERIES: readonly LineSeriesConfig[] = [
  {
    key: "tps1m",
    label: "TPS (1m)",
    color: SERIES_PRIMARY,
    axis: "left",
    getValue: (point) => point.tps1m,
  },
  {
    key: "msptAvg",
    label: "MSPT Avg",
    color: SERIES_SECONDARY,
    axis: "right",
    getValue: (point) => point.msptAvg,
  },
  {
    key: "msptP95",
    label: "MSPT P95",
    color: SERIES_TERTIARY,
    axis: "right",
    dashed: true,
    getValue: (point) => point.msptP95,
  },
];

export function ServerTpsMsptChart({
  points,
}: {
  readonly points: readonly ServerHealthSamplePoint[];
}) {
  const maxMspt = Math.max(
    50,
    ...points.map((point) => Math.max(point.msptAvg, point.msptP95)),
  );

  return (
    <HealthLineChartFrame
      points={points}
      caption="Tick rate (left: 0–20 TPS) vs tick duration (right: MSPT ms)"
      emptyMessage="No TPS or MSPT samples recorded in this window."
      series={TPS_MSPT_SERIES}
      leftMax={20}
      rightMax={maxMspt}
      formatLeftTick={(ratio) => formatDecimal(20 * ratio, 1)}
      formatRightTick={(ratio) => `${formatInt(maxMspt * ratio)}ms`}
      renderReadout={(point) => (
        <>
          <strong>{formatDateTime(point.capturedAt)}</strong>
          <span>
            TPS <strong>{formatDecimal(point.tps1m, 2)}</strong> (5m{" "}
            {formatDecimal(point.tps5m, 2)} · 15m{" "}
            {formatDecimal(point.tps15m, 2)}) · MSPT{" "}
            <strong>{formatDecimal(point.msptAvg, 1)} ms</strong> (P95{" "}
            {formatDecimal(point.msptP95, 1)} · Max{" "}
            {formatDecimal(point.msptMax, 1)})
          </span>
        </>
      )}
      renderTable={(recentSlice) => (
        <ResponsiveTable caption="TPS and MSPT sample history" compact>
          <thead>
            <tr>
              <th scope="col">Captured</th>
              <th scope="col" className="num-col">
                TPS 1m
              </th>
              <th scope="col" className="num-col">
                TPS 5m
              </th>
              <th scope="col" className="num-col">
                MSPT Avg
              </th>
              <th scope="col" className="num-col">
                MSPT P95
              </th>
              <th scope="col" className="num-col">
                MSPT Max
              </th>
            </tr>
          </thead>
          <tbody>
            {recentSlice.map((row) => (
              <tr key={row.capturedAt}>
                <th scope="row">{formatDateTime(row.capturedAt)}</th>
                <td data-label="TPS 1m" className="num-col">
                  {formatDecimal(row.tps1m, 2)}
                </td>
                <td data-label="TPS 5m" className="num-col">
                  {formatDecimal(row.tps5m, 2)}
                </td>
                <td data-label="MSPT Avg" className="num-col">
                  {formatDecimal(row.msptAvg, 1)} ms
                </td>
                <td data-label="MSPT P95" className="num-col">
                  {formatDecimal(row.msptP95, 1)} ms
                </td>
                <td data-label="MSPT Max" className="num-col">
                  {formatDecimal(row.msptMax, 1)} ms
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    />
  );
}

const RESOURCES_SERIES: readonly LineSeriesConfig[] = [
  {
    key: "loadedChunks",
    label: "Loaded Chunks",
    color: SERIES_PRIMARY,
    axis: "left",
    getValue: (point) => point.loadedChunks,
  },
  {
    key: "entities",
    label: "Entities",
    color: SERIES_SECONDARY,
    axis: "left",
    getValue: (point) => point.entities,
  },
  {
    key: "heapUsedMb",
    label: "JVM Heap (MB)",
    color: SERIES_TERTIARY,
    axis: "right",
    dashed: true,
    getValue: (point) => point.heapUsedMb,
  },
];

export function ServerResourcesChart({
  points,
}: {
  readonly points: readonly ServerHealthSamplePoint[];
}) {
  const maxWorldLoad = Math.max(
    100,
    ...points.map((point) => Math.max(point.loadedChunks, point.entities)),
  );
  const maxHeap = Math.max(
    1024,
    ...points.map((point) => Math.max(point.heapUsedMb, point.heapMaxMb)),
  );

  return (
    <HealthLineChartFrame
      points={points}
      caption="Loaded chunks & entities (left) vs JVM heap MB (right)"
      emptyMessage="No chunk, entity, or JVM heap samples recorded in this window."
      series={RESOURCES_SERIES}
      leftMax={maxWorldLoad}
      rightMax={maxHeap}
      formatLeftTick={(ratio) => formatInt(maxWorldLoad * ratio)}
      formatRightTick={(ratio) => `${formatInt(maxHeap * ratio)}M`}
      renderReadout={(point) => (
        <>
          <strong>{formatDateTime(point.capturedAt)}</strong>
          <span>
            <strong>{formatInt(point.loadedChunks)}</strong> chunks ·{" "}
            <strong>{formatInt(point.entities)}</strong> entities · Heap{" "}
            <strong>
              {formatInt(point.heapUsedMb)} / {formatInt(point.heapMaxMb)} MB
            </strong>{" "}
            · {formatCount(point.onlinePlayers, "player")} ·{" "}
            {formatCount(point.activeBots, "bot")}
          </span>
        </>
      )}
      renderTable={(recentSlice) => (
        <ResponsiveTable
          caption="Chunks, entities, and JVM heap sample history"
          compact
        >
          <thead>
            <tr>
              <th scope="col">Captured</th>
              <th scope="col" className="num-col">
                Chunks
              </th>
              <th scope="col" className="num-col">
                Entities
              </th>
              <th scope="col" className="num-col">
                Heap (MB)
              </th>
              <th scope="col" className="num-col">
                Players
              </th>
              <th scope="col" className="num-col">
                Bots
              </th>
            </tr>
          </thead>
          <tbody>
            {recentSlice.map((row) => (
              <tr key={row.capturedAt}>
                <th scope="row">{formatDateTime(row.capturedAt)}</th>
                <td data-label="Chunks" className="num-col">
                  {formatInt(row.loadedChunks)}
                </td>
                <td data-label="Entities" className="num-col">
                  {formatInt(row.entities)}
                </td>
                <td data-label="Heap (MB)" className="num-col">
                  {formatInt(row.heapUsedMb)} / {formatInt(row.heapMaxMb)}
                </td>
                <td data-label="Players" className="num-col">
                  {formatInt(row.onlinePlayers)}
                </td>
                <td data-label="Bots" className="num-col">
                  {formatInt(row.activeBots)}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      )}
    />
  );
}
