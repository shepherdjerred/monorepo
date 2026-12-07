import { useCallback, useState } from "react";
import type { DailyActivityPoint } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  formatCalendarDayLabel,
  formatCount,
  formatHours,
  formatInt,
} from "@shepherdjerred/storm-stats/client/format.ts";
import { ResponsiveTable } from "./sortable-table.tsx";

/* The SVG is drawn at its rendered width (one viewBox unit = one CSS pixel),
   so axis labels keep their font size instead of shrinking with the chart. */
const DEFAULT_SVG_WIDTH = 760;
const MIN_SVG_WIDTH = 240;
const SVG_HEIGHT = 220;
const PAD_LEFT = 46;
const PAD_RIGHT = 14;
const PAD_TOP = 14;
const PAD_BOTTOM = 28;
const PLOT_HEIGHT = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;
const AXIS_FONT_SIZE = 12;

/* Series colours come from the Storm palette: the theme accent, and the
   emphasized text ink, which stays distinct from every theme accent (OKLab
   CVD ΔE >= 15.8) and at >= 14:1 against the panel in both modes. */
const SERIES_PRIMARY = "var(--accent)";
const SERIES_SECONDARY = "var(--text-emphasized)";

const Y_GRID_RATIOS = [0, 0.5, 1] as const;

export function useChartWidth(): readonly [
  (node: HTMLDivElement | null) => (() => void) | undefined,
  number,
] {
  const [width, setWidth] = useState(DEFAULT_SVG_WIDTH);
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (node === null) {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect.width ?? DEFAULT_SVG_WIDTH;
      setWidth(Math.max(MIN_SVG_WIDTH, Math.round(measured)));
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);
  return [ref, width] as const;
}

export function tickAnchor(
  index: number,
  count: number,
): "start" | "middle" | "end" {
  if (index === 0) {
    return "start";
  }
  return index === count - 1 ? "end" : "middle";
}

function ChartCaption({
  caption,
  firstColor,
  firstLabel,
  secondColor,
  secondLabel,
}: {
  readonly caption: string;
  readonly firstColor: string;
  readonly firstLabel: string;
  readonly secondColor: string;
  readonly secondLabel: string;
}) {
  return (
    <figcaption>
      <span>{caption}</span>
      <span className="chart-legend">
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: firstColor }} />
          {firstLabel}
        </span>
        <span className="legend-item">
          <span className="legend-swatch" style={{ background: secondColor }} />
          {secondLabel}
        </span>
      </span>
    </figcaption>
  );
}

function ChartYAxisGrid({
  width,
  formatTick,
}: {
  readonly width: number;
  readonly formatTick: (ratio: number) => string;
}) {
  return (
    <>
      {Y_GRID_RATIOS.map((ratio) => {
        const y = PAD_TOP + PLOT_HEIGHT * (1 - ratio);
        return (
          <g key={ratio}>
            <line
              x1={PAD_LEFT}
              x2={width - PAD_RIGHT}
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
              {formatTick(ratio)}
            </text>
          </g>
        );
      })}
    </>
  );
}

export function DailyPlayersChart({
  points,
  caption,
}: {
  readonly points: readonly DailyActivityPoint[];
  readonly caption: string;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [wrapRef, svgWidth] = useChartWidth();

  if (points.length === 0) {
    return <p className="panel-subtitle">No daily player history available.</p>;
  }

  const maxPlayers = Math.max(
    1,
    ...points.map((point) =>
      Math.max(point.uniquePlayers, point.returningPlayers + point.newPlayers),
    ),
  );
  const lastPoint = points.at(-1);
  const selected =
    activeIndex === null ? lastPoint : (points[activeIndex] ?? lastPoint);
  const plotWidth = svgWidth - PAD_LEFT - PAD_RIGHT;
  const slotWidth = plotWidth / points.length;
  const barWidth = Math.max(2, Math.min(18, slotWidth * 0.68));

  return (
    <figure className="chart-figure">
      <ChartCaption
        caption={caption}
        firstColor={SERIES_PRIMARY}
        firstLabel="Returning"
        secondColor={SERIES_SECONDARY}
        secondLabel="New Players"
      />

      {selected === undefined ? null : (
        <div className="chart-readout">
          <strong>{formatCalendarDayLabel(selected.day)}</strong>
          <span>
            <strong>{formatInt(selected.uniquePlayers)}</strong> unique (
            {formatInt(selected.returningPlayers)} returning ·{" "}
            {formatInt(selected.newPlayers)} new) ·{" "}
            {formatCount(selected.sessions, "session")}
          </span>
        </div>
      )}

      <div className="chart-svg-wrap" ref={wrapRef}>
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${String(svgWidth)} ${String(SVG_HEIGHT)}`}
          className="chart-svg"
        >
          <ChartYAxisGrid
            width={svgWidth}
            formatTick={(ratio) => formatInt(Math.round(maxPlayers * ratio))}
          />

          {points.map((point, index) => {
            const x = PAD_LEFT + index * slotWidth + (slotWidth - barWidth) / 2;
            const returningH =
              (point.returningPlayers / maxPlayers) * PLOT_HEIGHT;
            const newH = (point.newPlayers / maxPlayers) * PLOT_HEIGHT;
            const returningY = PAD_TOP + PLOT_HEIGHT - returningH;
            const newY = returningY - newH;
            const showTick =
              index === 0 ||
              index === points.length - 1 ||
              index === Math.floor(points.length / 2);

            return (
              <g
                key={point.day}
                onMouseEnter={() => {
                  setActiveIndex(index);
                }}
              >
                <rect
                  x={PAD_LEFT + index * slotWidth}
                  y={PAD_TOP}
                  width={slotWidth}
                  height={PLOT_HEIGHT}
                  fill="transparent"
                />
                {returningH > 0 ? (
                  <rect
                    x={x}
                    y={returningY}
                    width={barWidth}
                    height={returningH}
                    rx={1.5}
                    fill={SERIES_PRIMARY}
                  />
                ) : null}
                {newH > 0 ? (
                  <rect
                    x={x}
                    y={newY}
                    width={barWidth}
                    height={newH}
                    rx={1.5}
                    fill={SERIES_SECONDARY}
                    stroke="var(--bg-panel)"
                    strokeWidth={1}
                  />
                ) : null}
                {showTick ? (
                  <text
                    x={
                      index === 0
                        ? x
                        : index === points.length - 1
                          ? x + barWidth
                          : x + barWidth / 2
                    }
                    y={SVG_HEIGHT - 8}
                    textAnchor={tickAnchor(index, points.length)}
                    fontSize={AXIS_FONT_SIZE}
                    fill="var(--text-muted)"
                  >
                    {formatCalendarDayLabel(point.day)}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      <DailyTabularSummary points={points} caption={`${caption} (table)`} />
    </figure>
  );
}

export function DailyPlaytimeChart({
  points,
  caption,
}: {
  readonly points: readonly DailyActivityPoint[];
  readonly caption: string;
}) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [wrapRef, svgWidth] = useChartWidth();

  if (points.length === 0) {
    return (
      <p className="panel-subtitle">No daily playtime history available.</p>
    );
  }

  const maxHours = Math.max(
    1,
    ...points.map((point) => Math.max(point.connectedHours, point.activeHours)),
  );
  const lastPoint = points.at(-1);
  const selected =
    activeIndex === null ? lastPoint : (points[activeIndex] ?? lastPoint);
  const plotWidth = svgWidth - PAD_LEFT - PAD_RIGHT;
  const stepX = points.length > 1 ? plotWidth / (points.length - 1) : plotWidth;

  const connectedCoords = points.map((point, index) => {
    const x = PAD_LEFT + index * stepX;
    const y = PAD_TOP + PLOT_HEIGHT * (1 - point.connectedHours / maxHours);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const activeCoords = points.map((point, index) => {
    const x = PAD_LEFT + index * stepX;
    const y = PAD_TOP + PLOT_HEIGHT * (1 - point.activeHours / maxHours);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const baselineY = (PAD_TOP + PLOT_HEIGHT).toFixed(1);
  const lastX = (PAD_LEFT + (points.length - 1) * stepX).toFixed(1);
  const connectedArea = `${String(PAD_LEFT)},${baselineY} ${connectedCoords.join(" ")} ${lastX},${baselineY}`;
  const activeArea = `${String(PAD_LEFT)},${baselineY} ${activeCoords.join(" ")} ${lastX},${baselineY}`;

  return (
    <figure className="chart-figure">
      <ChartCaption
        caption={caption}
        firstColor={SERIES_SECONDARY}
        firstLabel="Connected Hours"
        secondColor={SERIES_PRIMARY}
        secondLabel="Active Hours"
      />

      {selected === undefined ? null : (
        <div className="chart-readout">
          <strong>{formatCalendarDayLabel(selected.day)}</strong>
          <span>
            <strong>{formatHours(selected.activeHours)}</strong> active /{" "}
            <strong>{formatHours(selected.connectedHours)}</strong> connected
          </span>
        </div>
      )}

      <div className="chart-svg-wrap" ref={wrapRef}>
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${String(svgWidth)} ${String(SVG_HEIGHT)}`}
          className="chart-svg"
        >
          <ChartYAxisGrid
            width={svgWidth}
            formatTick={(ratio) => formatHours(maxHours * ratio)}
          />

          <polygon
            points={connectedArea}
            fill={SERIES_SECONDARY}
            opacity="0.1"
          />
          <polyline
            points={connectedCoords.join(" ")}
            fill="none"
            stroke={SERIES_SECONDARY}
            strokeWidth="2"
          />
          <polygon points={activeArea} fill={SERIES_PRIMARY} opacity="0.28" />
          <polyline
            points={activeCoords.join(" ")}
            fill="none"
            stroke={SERIES_PRIMARY}
            strokeWidth="2.4"
          />

          {points.map((point, index) => {
            const slotW = plotWidth / points.length;
            return (
              <rect
                key={point.day}
                x={PAD_LEFT + index * slotW}
                y={PAD_TOP}
                width={slotW}
                height={PLOT_HEIGHT}
                fill="transparent"
                onMouseEnter={() => {
                  setActiveIndex(index);
                }}
              />
            );
          })}
        </svg>
      </div>

      <DailyTabularSummary points={points} caption={`${caption} (table)`} />
    </figure>
  );
}

function DailyTabularSummary({
  points,
  caption,
}: {
  readonly points: readonly DailyActivityPoint[];
  readonly caption: string;
}) {
  const recentSlice = points.slice(-14).reverse();
  return (
    <details className="session-disclosure">
      <summary>
        <span className="panel-subtitle">
          View daily tabular figures (latest {formatInt(recentSlice.length)} of{" "}
          {formatCount(points.length, "day")})
        </span>
      </summary>
      <div style={{ padding: "0.65rem" }}>
        <ResponsiveTable caption={caption} compact>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col" className="num-col">
                Unique
              </th>
              <th scope="col" className="num-col">
                New
              </th>
              <th scope="col" className="num-col">
                Active
              </th>
              <th scope="col" className="num-col">
                Connected
              </th>
              <th scope="col" className="num-col">
                Sessions
              </th>
            </tr>
          </thead>
          <tbody>
            {recentSlice.map((row) => (
              <tr key={row.day}>
                <th scope="row">{row.day}</th>
                <td data-label="Unique" className="num-col">
                  {formatInt(row.uniquePlayers)}
                </td>
                <td data-label="New" className="num-col">
                  {formatInt(row.newPlayers)}
                </td>
                <td data-label="Active" className="num-col">
                  {formatHours(row.activeHours)}
                </td>
                <td data-label="Connected" className="num-col">
                  {formatHours(row.connectedHours)}
                </td>
                <td data-label="Sessions" className="num-col">
                  {formatInt(row.sessions)}
                </td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      </div>
    </details>
  );
}
