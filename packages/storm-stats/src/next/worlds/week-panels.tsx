/** One world's week: trips, deaths and the game's anonymous counts. */
import {
  BarList,
  StatTiles,
  type BarRow,
  type StatTile,
} from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { damageLabel } from "@shepherdjerred/storm-stats/shared/format/death-causes.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import type {
  WorldResponse,
  WorldWeek,
} from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import {
  count,
  daysNote,
  hours,
  thingName,
  worldHref,
  worldName,
} from "./names.ts";
import { TowerMap } from "./tower-map.tsx";

export function WorldTiles({ data }: { readonly data: WorldResponse }) {
  const { month, week } = data;
  const tripsIn = week?.tripsIn ?? null;
  const items: StatTile[] = [
    ...(month === null
      ? []
      : [
          {
            key: "hours",
            label: "played in 30 days",
            value: hours(month.activeMs),
          },
          {
            key: "players",
            label: "players in 30 days",
            value: count(month.players),
          },
        ]),
    ...(tripsIn === null
      ? []
      : [{ key: "in", label: "trips in, 7 days", value: count(tripsIn) }]),
    ...(week === null
      ? []
      : [
          { key: "deaths", label: "deaths, 7 days", value: count(week.deaths) },
        ]),
  ];
  return items.length === 0 ? null : (
    <div className="stormPanel statsWorldTiles">
      <StatTiles items={items} />
    </div>
  );
}

/** A panel of bars for the week, hidden while it has none. */
function Bars({
  title,
  note,
  countedSince,
  rows,
}: {
  readonly title: string;
  readonly note: string | undefined;
  /** A stream of the coverage read, for a count that started later. */
  readonly countedSince?: string;
  readonly rows: readonly BarRow[];
}) {
  return (
    <DataPanel
      title={title}
      hasData={rows.length > 0}
      {...(countedSince === undefined ? { note } : { countedSince })}
    >
      <BarList rows={rows} />
    </DataPanel>
  );
}

const counter = (key: string) => `counter:${key}`;

function causeName({ kind, id }: WorldWeek["causes"][number]): string {
  if (kind === "player") return "Another player";
  if (kind === "environment") return damageLabel(id) ?? "Something else";
  return id === "" || id === "NPC" ? "A creature" : thingName(id);
}

/** Deaths by plain cause: several of the game's causes can share one name. */
function causeRows(causes: WorldWeek["causes"]): BarRow[] {
  const deaths = new Map<string, number>();
  for (const cause of causes) {
    const label = causeName(cause);
    deaths.set(label, (deaths.get(label) ?? 0) + cause.deaths);
  }
  return [...deaths]
    .toSorted(([, first], [, second]) => second - first)
    .map(([label, value]) => ({ key: label, label, value }));
}

function trips(ends: WorldWeek["arrivals"], word: "From" | "To"): BarRow[] {
  return ends.map(({ world, trips: made }) => ({
    key: world,
    label: `${word} ${worldName(world)}`,
    href: worldHref(world),
    value: made,
  }));
}

export function WeekPanels({
  week,
  note,
}: {
  readonly week: WorldWeek;
  readonly note: string | undefined;
}) {
  const { blocks, dragons, visits } = week;
  return (
    <>
      <div className="statsWorldPair">
        <Bars
          title="Arrivals"
          note={note}
          rows={trips(week.arrivals, "From")}
        />
        <Bars
          title="Departures"
          note={note}
          rows={trips(week.departures, "To")}
        />
      </div>
      <div className="statsWorldPair">
        <Bars
          title="How players died here"
          note={note}
          rows={causeRows(week.causes)}
        />
        <Bars
          title="Mobs slain here"
          note={note}
          rows={week.mobs.map(({ mob, kills }) => ({
            key: mob,
            label: thingName(mob),
            value: kills,
          }))}
        />
      </div>
      <Bars
        title="Busiest launch towers"
        note={note}
        countedSince={counter("launch_tower_flights")}
        rows={week.towers.map(({ tower, flights }) => ({
          key: tower,
          label: tower === "other" ? "Other" : `Tower ${tower}`,
          value: flights,
        }))}
      />
      <div className="statsWorldPair">
        <Bars
          title="Where random teleports landed"
          note={note}
          countedSince={counter("random_teleports")}
          rows={week.teleports.map(({ biome, count: landed }) => ({
            key: biome,
            label: inWords(biome),
            value: landed,
          }))}
        />
        <Bars
          title="Blocks"
          note={note}
          countedSince={counter("blocks")}
          rows={
            blocks === null
              ? []
              : [
                  { key: "placed", label: "Placed", value: blocks.placed },
                  { key: "broken", label: "Broken", value: blocks.broken },
                ]
          }
        />
      </div>
      <Bars
        title="Quest givers visited"
        note={note}
        countedSince={counter("quest_giver_visits")}
        rows={week.givers.map(({ id, count: visited }) => ({
          key: id,
          label: inWords(id),
          value: visited,
        }))}
      />
      <Bars
        title="Dragon fights"
        note={note}
        countedSince={counter("dragon_fights")}
        rows={
          dragons === null
            ? []
            : [
                { key: "started", label: "Started", value: dragons.started },
                { key: "won", label: "Won", value: dragons.won },
              ]
        }
      />
      <DataPanel
        title="Visits to Creative"
        hasData={visits !== null}
        countedSince={counter("creative_visits")}
      >
        <p>{count(visits ?? 0)} visits in the last 7 days.</p>
      </DataPanel>
    </>
  );
}

export function TowersPanel() {
  return (
    <DataPanel title="Launch towers" hasData>
      <TowerMap />
    </DataPanel>
  );
}

export const weekNote = (data: WorldResponse) => daysNote(data.days.week);
