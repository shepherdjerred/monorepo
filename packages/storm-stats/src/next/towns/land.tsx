import type { ReactNode } from "react";
import {
  BarList,
  Panel,
  TooltipGroup,
  tooltipMark,
} from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import {
  CHART_COLORS,
  chartPaint,
} from "@shepherdjerred/storm-stats/next/ui/charts/palette.ts";
import "@shepherdjerred/storm-stats/next/ui/charts/charts.css";
import type { Settlement } from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import {
  formatCalendarDayLabel,
  formatCount,
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  foundedByWeek,
  landShares,
  memberGroups,
  type LandShare,
} from "./data.ts";

// Towns as a group and camps as a group keep these everywhere on the page, so
// no single town takes them.
const TOWNS_PAINT = chartPaint("green");
const CAMPS_PAINT = chartPaint("grey");
const TOWN_COLORS = CHART_COLORS.filter(
  (color) => color !== "green" && color !== "grey" && color !== "slate",
);

function paint({ group }: LandShare, index: number): string {
  if (group === "camps") return CAMPS_PAINT;
  if (group === "others") return chartPaint("slate");
  return chartPaint(TOWN_COLORS[index] ?? "slate");
}

export function LandShares({
  towns,
}: {
  readonly towns: readonly Settlement[];
}): ReactNode {
  const shares = landShares(towns, TOWN_COLORS.length);
  const total = shares.reduce((sum, { claims }) => sum + claims, 0);
  const parts = shares.map((share, index) => ({
    ...share,
    color: paint(share, index),
    percent: formatPercent((share.claims / total) * 100, 0),
  }));
  return (
    <DataPanel title="Who holds the land" variant="minor" hasData={total > 0}>
      {/* The chart colours are only set inside a chart. */}
      <div className="statsChart">
        <TooltipGroup label="Share of claimed land">
          <div className="townsShare">
            {parts.map(({ key, label, claims, color }) => (
              <span
                key={key}
                style={{ flexGrow: claims, background: color }}
                {...tooltipMark(`${label}: ${formatCount(claims, "chunk")}`)}
              />
            ))}
          </div>
        </TooltipGroup>
        <ul className="townsKey" aria-label="Share of claimed land">
          {parts.map(({ key, label, color, percent }) => (
            <li key={key}>
              <span
                className="townsSwatch"
                style={{ background: color }}
                aria-hidden="true"
              />
              {label} <b>{percent}</b>
            </li>
          ))}
        </ul>
      </div>
      <p className="townsNote stormMuted">
        {formatCount(total, "chunk")} claimed across every world.
      </p>
    </DataPanel>
  );
}

function Founded({
  towns,
}: {
  readonly towns: readonly Settlement[];
}): ReactNode {
  const weeks = foundedByWeek(towns);
  const most = Math.max(...weeks.map((week) => week.towns + week.camps));
  return (
    <Panel title="Started each week" variant="minor">
      <div className="statsChart">
        <ul className="townsKey" aria-label="Colours">
          <li>
            <span
              className="townsSwatch"
              style={{ background: TOWNS_PAINT }}
              aria-hidden="true"
            />
            Towns
          </li>
          <li>
            <span
              className="townsSwatch"
              style={{ background: CAMPS_PAINT }}
              aria-hidden="true"
            />
            Camps
          </li>
        </ul>
        <ul className="townsWeeks">
          {weeks.map(({ week, towns: founded, camps }) => (
            <li key={week}>
              <span>{formatCalendarDayLabel(week)}</span>
              <span className="townsWeekBar" aria-hidden="true">
                <span
                  style={{
                    width: `${String((founded / most) * 100)}%`,
                    background: TOWNS_PAINT,
                  }}
                />
                <span
                  style={{
                    width: `${String((camps / most) * 100)}%`,
                    background: CAMPS_PAINT,
                  }}
                />
              </span>
              <b>
                {formatInt(founded + camps)}
                <span className="stormVisuallyHidden">
                  : {formatCount(founded, "town")}, {formatCount(camps, "camp")}
                </span>
              </b>
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}

export function Breakdown({
  towns,
}: {
  readonly towns: readonly Settlement[];
}): ReactNode {
  return (
    <div className="townsColumns">
      <Panel title="How many live there" variant="minor">
        <BarList rows={memberGroups(towns)} />
      </Panel>
      {towns.some(({ founded }) => founded !== null) ? (
        <Founded towns={towns} />
      ) : null}
    </div>
  );
}
