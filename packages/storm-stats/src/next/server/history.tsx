/** When people play, and how much, since the records began. */
import { BarList } from "@shepherdjerred/storm-theme/react";
import {
  OnlineActivityResponseSchema,
  type OnlineActivityResponse,
} from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import { ColumnChart } from "@shepherdjerred/storm-stats/next/ui/charts/column-chart.tsx";
import { WeekHourHeatmap } from "@shepherdjerred/storm-stats/next/ui/charts/heatmap.tsx";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCalendarDayLabel,
  formatModeLabel,
  formatWorldLabel,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { useServerReport } from "./address.ts";
import { hourCount, hoursText } from "./numbers.ts";

const PLAYER_DAYS = 30;

export const useTrends = () =>
  useApiQuery("/api/v1/trends", OnlineActivityResponseSchema);

/** The full days with records, ending yesterday. */
function fullDays(data: OnlineActivityResponse, since: string) {
  // The series ends today, which isn't over.
  return data.dailySeries180d.slice(0, -1).filter(({ day }) => day >= since);
}

function Charts({
  data,
  since,
}: {
  readonly data: OnlineActivityResponse;
  readonly since: string;
}) {
  const days = fullDays(data, since);
  const recent = days.slice(-PLAYER_DAYS);
  const played = data.punchcard.some((cell) => cell.activeHours > 0);
  return (
    <>
      <DataPanel
        variant="minor"
        title="When people play"
        note={`Hours played since ${formatCalendarDayLabel(since)}, Pacific time`}
        hasData={played}
      >
        <WeekHourHeatmap
          label="Hours played by weekday and hour"
          format={hoursText}
          cells={data.punchcard.map((cell) => ({
            dayOfWeek: cell.dayOfWeek,
            hour: cell.hour,
            value: cell.activeHours,
          }))}
        />
        <details className="serverDetails">
          <summary>Busiest times</summary>
          <ul>
            {data.punchcard
              .filter((cell) => cell.activeHours > 0)
              .sort((a, b) => b.activeHours - a.activeHours)
              .slice(0, 5)
              .map((cell) => (
                <li key={`${String(cell.dayOfWeek)}-${String(cell.hour)}`}>
                  {WEEKDAYS[cell.dayOfWeek]} at {String(cell.hour)}:00 ·{" "}
                  {hoursText(cell.activeHours)} by {cell.uniquePlayers} players
                  in {cell.sessions} sessions
                </li>
              ))}
          </ul>
        </details>
      </DataPanel>
      <DataPanel
        variant="minor"
        title={`Hours played each day since ${formatCalendarDayLabel(days[0]?.day ?? since)}`}
        hasData={days.length > 0}
      >
        <ColumnChart
          label="Hours played each day"
          format={hourCount}
          series={[
            {
              name: "Hours played",
              color: "teal",
              points: days.map(({ day, activeHours }) => ({
                day,
                value: activeHours,
              })),
            },
          ]}
        />
      </DataPanel>
      <DataPanel
        variant="minor"
        title={`Players each day, last ${String(recent.length)} days`}
        hasData={recent.length > 0}
      >
        <ColumnChart
          label="Players each day"
          series={[
            {
              name: "Players",
              color: "teal",
              points: recent.map(({ day, uniquePlayers }) => ({
                day,
                value: uniquePlayers,
              })),
            },
          ]}
        />
      </DataPanel>
    </>
  );
}

const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const rows = (
  entries: readonly {
    readonly key: string;
    readonly label: string;
    readonly hours: number;
  }[],
) =>
  entries.map(({ key, label, hours }) => ({
    key,
    label,
    value: hours,
    display: hoursText(hours),
  }));

/** Hours played in each world and game mode over the chosen dates. */
function Places() {
  const report = useServerReport("activity");
  const playtime = report.data?.playtime;
  return (
    <>
      <DataPanel
        variant="minor"
        title="Hours played by world"
        note="Over the dates above"
        hasData={(playtime?.worlds.length ?? 0) > 0}
      >
        <BarList
          rows={rows(
            (playtime?.worlds ?? []).map(({ world, hours }) => ({
              key: world,
              label: formatWorldLabel(world),
              hours,
            })),
          )}
        />
      </DataPanel>
      <DataPanel
        variant="minor"
        title="Hours played by game mode"
        note="Over the dates above"
        hasData={(playtime?.modes.length ?? 0) > 0}
      >
        <BarList
          rows={rows(
            (playtime?.modes ?? []).map(({ mode, hours }) => ({
              key: mode,
              label: formatModeLabel(mode),
              hours,
            })),
          )}
        />
      </DataPanel>
    </>
  );
}

export function History() {
  const trends = useTrends();
  const report = useServerReport("activity");
  const since = report.data?.recordsSince;
  return (
    <>
      <QueryRegion query={trends} label="Loading the history">
        {(data) =>
          since === undefined ? null : <Charts data={data} since={since} />
        }
      </QueryRegion>
      <Places />
    </>
  );
}
