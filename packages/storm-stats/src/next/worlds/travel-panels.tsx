/** Trips between worlds and refusals in protected land. Totals only. */
import {
  BarList,
  StatTiles,
  type StatTile,
} from "@shepherdjerred/storm-theme/react";
import { ColumnChart } from "@shepherdjerred/storm-stats/next/ui/charts/column-chart.tsx";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import type { WorldsResponse } from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { actionName, count, daysNote, wayName, worldName } from "./names.ts";
import { LEFT_OUT } from "./share-panels.tsx";

type Travel = NonNullable<WorldsResponse["travel"]>;

function tiles({ trips, travellers, stargate }: Travel): StatTile[] {
  const items = [
    { key: "trips", label: "trips between worlds", value: trips },
    { key: "travellers", label: "travellers", value: travellers },
    { key: "stargate", label: "by Stargate", value: stargate },
  ];
  return items.flatMap(({ key, label, value }) =>
    value === null ? [] : [{ key, label, value: count(value) }],
  );
}

function Trips({
  travel,
  note,
}: {
  readonly travel: Travel;
  readonly note: string | undefined;
}) {
  return (
    <>
      <DataPanel title="Travel" note={note} hasData id="travel">
        <StatTiles items={tiles(travel)} />
        <p className="statsWorldsNote">
          Trips between the worlds listed here. {LEFT_OUT}
        </p>
      </DataPanel>
      <DataPanel title="Busiest routes" note={note} hasData>
        <BarList
          ranked
          rows={travel.routes.map(({ from, to, trips }) => ({
            key: `${from} ${to}`,
            label: `${worldName(from)} to ${worldName(to)}`,
            value: trips,
          }))}
        />
      </DataPanel>
      <DataPanel title="How they got there" note={note} hasData>
        <BarList
          rows={travel.ways.map(({ way, trips }) => ({
            key: way,
            label: wayName(way),
            value: trips,
          }))}
        />
      </DataPanel>
      <DataPanel
        title="World changes each day"
        hasData={travel.daily.length > 0}
      >
        <ColumnChart
          label="Trips between worlds each day"
          series={[
            {
              name: "Trips",
              points: travel.daily.map(({ day, trips }) => ({
                day,
                value: trips,
              })),
            },
          ]}
          format={count}
        />
      </DataPanel>
    </>
  );
}

export function TravelPanels({
  data,
  alone,
}: {
  readonly data: WorldsResponse;
  /** The section on its own, which says so when there is nothing. */
  readonly alone: boolean;
}) {
  const note = daysNote(data.week);
  if (data.travel === null && data.blocked.length === 0) {
    return alone ? (
      <EmptyState>No travel between worlds to show yet.</EmptyState>
    ) : null;
  }
  return (
    <>
      {data.travel === null ? null : <Trips travel={data.travel} note={note} />}
      <DataPanel
        title="Blocked actions in protected land"
        note={note}
        hasData={data.blocked.length > 0}
      >
        <BarList
          rows={data.blocked.map(({ action, count: refused }) => ({
            key: action,
            label: actionName(action),
            value: refused,
          }))}
        />
      </DataPanel>
    </>
  );
}
