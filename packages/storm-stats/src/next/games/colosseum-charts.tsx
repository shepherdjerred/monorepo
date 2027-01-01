/** The Colosseum's own charts, built from the shared chart parts. */
import type { ReactNode } from "react";
import { TooltipGroup, tooltipMark } from "@shepherdjerred/storm-theme/react";
import type { Colosseum } from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import {
  ChartFrame,
  useMeasuredWidth,
} from "@shepherdjerred/storm-stats/next/ui/charts/chart-frame.tsx";
import {
  CHART_COLORS,
  chartPaint,
} from "@shepherdjerred/storm-stats/next/ui/charts/palette.ts";
import { axisTicks } from "@shepherdjerred/storm-stats/next/ui/charts/scale.ts";
import {
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatClock } from "./format.ts";

const LEFT = 36;
const RIGHT = 12;
const TOP = 10;
const BOTTOM = 26;
const HEIGHT = 220;
/** The least room between two labelled waves. */
const LABEL_GAP = 22;

function YAxis({
  ticks,
  width,
  y,
}: {
  readonly ticks: readonly number[];
  readonly width: number;
  readonly y: (value: number) => number;
}) {
  return ticks.map((tick) => (
    <g key={tick} aria-hidden="true">
      <line
        className={tick === 0 ? "statsChartBase" : "statsChartGrid"}
        x1={LEFT}
        x2={width - RIGHT}
        y1={y(tick)}
        y2={y(tick)}
      />
      <text x={LEFT - 6} y={y(tick) + 4} textAnchor="end">
        {formatInt(tick)}
      </text>
    </g>
  ));
}

const yScale = (high: number) => (value: number) =>
  TOP + ((high - value) / high) * (HEIGHT - TOP - BOTTOM);

/** The boss waves with room for their number, the final one first served. */
function labelled(waves: readonly number[], x: (wave: number) => number) {
  const kept: number[] = [];
  for (const wave of waves.toSorted((a, b) => b - a)) {
    const next = kept.at(-1);
    if (next === undefined || x(next) - x(wave) >= LABEL_GAP) kept.push(wave);
  }
  return kept;
}

/** A falling step line: the runs that reached each wave. */
export function StillGoingChart({
  stillGoing,
  bosses,
  runs,
}: {
  readonly stillGoing: Colosseum["stillGoing"];
  readonly bosses: Colosseum["bosses"];
  readonly runs: number;
}): ReactNode {
  const [measure, width] = useMeasuredWidth();
  const label = "Runs still going at each wave";
  const names = new Map(bosses.map((boss) => [boss.wave, boss.name]));
  const ticks = axisTicks(stillGoing);
  const y = yScale(ticks.at(-1) ?? 1);
  const slot = Math.max(0, width - LEFT - RIGHT) / stillGoing.length;
  const left = (wave: number) => LEFT + (wave - 1) * slot;
  const middle = (wave: number) => left(wave) + slot / 2;
  const describe = (wave: number, reached: number) => {
    const boss = names.get(wave);
    return `Wave ${formatInt(wave)}${boss === undefined ? "" : `, ${boss}`}: ${formatInt(reached)} of ${formatCount(runs, "run")} reached it`;
  };
  const path = stillGoing
    .map((reached, index) => {
      const start = index === 0 ? `M${String(LEFT)} ` : "V";
      return `${start}${String(y(reached))}H${String(left(index + 2))}`;
    })
    .join("");

  return (
    <ChartFrame
      label={label}
      rowTitle="Wave"
      columnTitles={["Runs that reached it"]}
      rows={stillGoing.map((reached, index) => {
        const wave = index + 1;
        const boss = names.get(wave);
        return {
          key: String(wave),
          header: `${formatInt(wave)}${boss === undefined ? "" : `, ${boss}`}`,
          cells: [formatInt(reached)],
        };
      })}
    >
      <div ref={measure} className="statsChartPlot">
        {width === 0 ? null : (
          <TooltipGroup label={label}>
            <svg width={width} height={HEIGHT}>
              <YAxis ticks={ticks} width={width} y={y} />
              <path
                className="statsChartLine"
                aria-hidden="true"
                d={path}
                stroke={chartPaint("gold")}
              />
              {[...names.keys()].map((wave) => (
                <circle
                  key={wave}
                  className="statsChartDot"
                  aria-hidden="true"
                  cx={middle(wave)}
                  cy={HEIGHT - BOTTOM}
                  r="4"
                  fill={chartPaint("gold")}
                />
              ))}
              {labelled([...names.keys()], middle).map((wave) => (
                <text
                  key={wave}
                  aria-hidden="true"
                  x={middle(wave)}
                  y={HEIGHT - 6}
                  textAnchor="middle"
                >
                  {formatInt(wave)}
                </text>
              ))}
              {stillGoing.map((reached, index) => (
                <rect
                  // The position is the wave.
                  key={left(index + 1)}
                  className="statsChartDay"
                  x={left(index + 1)}
                  y={TOP}
                  width={slot}
                  height={HEIGHT - TOP - BOTTOM}
                  {...tooltipMark(describe(index + 1, reached))}
                />
              ))}
            </svg>
          </TooltipGroup>
        )}
      </div>
    </ChartFrame>
  );
}

/** A colour for a team size, the same whatever sizes are on the chart. */
const teamPaint = (players: number) =>
  chartPaint(CHART_COLORS[(players - 1) % CHART_COLORS.length] ?? "grey");

/** One dot for each run: minutes across, waves up. */
export function PaceChart({
  paces,
}: {
  readonly paces: Colosseum["paces"];
}): ReactNode {
  const [measure, width] = useMeasuredWidth();
  const label = "Waves against minutes played";
  const minutes = paces.map((run) => run.durationMs / 60_000);
  const across = axisTicks(minutes);
  const up = axisTicks(paces.map((run) => run.wave));
  const y = yScale(up.at(-1) ?? 1);
  const x = (value: number) =>
    LEFT + (value / (across.at(-1) ?? 1)) * (width - LEFT - RIGHT);
  const sizes = [...new Set(paces.map((run) => run.players))].toSorted(
    (a, b) => a - b,
  );
  // Runs can match exactly, so each needs its place among them in its key.
  const rows = paces.map((run, index) => ({ ...run, key: String(index) }));

  return (
    <ChartFrame
      label={label}
      legend={sizes.map((players) => ({
        name: formatCount(players, "player"),
        swatch: (
          <span
            className="statsChartSwatch"
            aria-hidden="true"
            style={{ background: teamPaint(players) }}
          />
        ),
      }))}
      rowTitle="Time played"
      columnTitles={["Wave", "Players"]}
      rows={rows.map((run) => ({
        key: run.key,
        header: formatClock(run.durationMs),
        cells: [formatInt(run.wave), formatInt(run.players)],
      }))}
    >
      <div ref={measure} className="statsChartPlot">
        {width === 0 ? null : (
          <TooltipGroup label={label}>
            <svg width={width} height={HEIGHT}>
              <YAxis ticks={up} width={width} y={y} />
              {across.map((tick) => (
                <text
                  key={tick}
                  aria-hidden="true"
                  x={x(tick)}
                  y={HEIGHT - 6}
                  textAnchor={tick === across.at(-1) ? "end" : "middle"}
                >
                  {formatInt(tick)} min
                </text>
              ))}
              {rows.map((run) => (
                <circle
                  key={run.key}
                  className="statsChartDot"
                  cx={x(run.durationMs / 60_000)}
                  cy={y(run.wave)}
                  r="6"
                  fill={teamPaint(run.players)}
                  {...tooltipMark(
                    `Wave ${formatInt(run.wave)} after ${formatClock(run.durationMs)}, ${formatCount(run.players, "player")}`,
                  )}
                />
              ))}
            </svg>
          </TooltipGroup>
        )}
      </div>
    </ChartFrame>
  );
}
