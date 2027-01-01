import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { iconFile } from "@shepherdjerred/storm-theme/art";
import {
  BarList,
  DataTable,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import { ColumnChart } from "@shepherdjerred/storm-stats/next/ui/charts/column-chart.tsx";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { MAX_TRACK_LEVEL } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  PerkTracksResponse,
  TrackHolder,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import { TRACKS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-catalog.ts";
import { Pips, TrackColors, trackPaint } from "./parts.tsx";

const { numerals, tracks: TRACKS } = TRACKS_CATALOG;

function TrackCards({ players }: { readonly players: readonly TrackHolder[] }) {
  return (
    <ul className="statsTrackCards">
      {TRACKS.map(({ id, name }) => {
        const holders = players.filter(({ levels }) => levels[id] > 0);
        const highest = Math.max(0, ...holders.map(({ levels }) => levels[id]));
        return (
          <li key={id}>
            <SiteLink href={`/perks/${id}`}>
              <Picture file={iconFile(id)} size={32} slot />
              <span className="statsTrackText">
                <b>{name}</b>
                <span className="stormMuted">
                  {holders.length === 0
                    ? "Nobody yet"
                    : `${formatCount(holders.length, "player")} · highest level ${numerals[highest - 1] ?? ""}`}
                </span>
                <Pips track={id} level={highest} max={MAX_TRACK_LEVEL} />
              </span>
            </SiteLink>
          </li>
        );
      })}
    </ul>
  );
}

/** "11 players with 1 track, 3 players with 2 tracks." */
function spread(players: readonly TrackHolder[]): string {
  const counts = new Map<number, number>();
  for (const { levels } of players) {
    const tracks = Object.values(levels).filter((level) => level > 0).length;
    counts.set(tracks, (counts.get(tracks) ?? 0) + 1);
  }
  return `${[...counts.entries()]
    .toSorted(([a], [b]) => a - b)
    .map(
      ([tracks, count]) =>
        `${formatCount(count, "player")} with ${formatCount(tracks, "track")}`,
    )
    .join(", ")}.`;
}

const total = ({ levels }: TrackHolder) =>
  Object.values(levels).reduce((sum, level) => sum + level, 0);

/** On a phone the four track columns become one. */
function heldTracks({ levels }: TrackHolder): string {
  return TRACKS.filter(({ id }) => levels[id] > 0)
    .map(({ id, name }) => `${name}\u{A0}${numerals[levels[id] - 1] ?? ""}`)
    .join(", ");
}

const COLUMNS: readonly DataColumn<TrackHolder>[] = [
  {
    key: "player",
    header: "Player",
    rowHeader: true,
    cell: ({ player }) => <PlayerLink {...player} />,
  },
  {
    key: "held",
    header: "Tracks",
    cell: (holder) => <span className="statsHeld">{heldTracks(holder)}</span>,
  },
  ...TRACKS.map(({ id, name }) => ({
    key: id,
    header: name,
    cell: ({ levels }: TrackHolder) => (
      <Pips track={id} level={levels[id]} max={MAX_TRACK_LEVEL} />
    ),
  })),
  { key: "total", header: "Total", align: "end", cell: total },
];

function Spend({ spend }: { readonly spend: PerkTracksResponse["spend"] }) {
  const recent = spend.days.reduce((sum, { spent }) => sum + spent, 0);
  return (
    <DataPanel
      title="Crystals spent on tracks, last 14 days"
      variant="minor"
      hasData={spend.days.length > 0}
    >
      <ColumnChart
        label="Crystals spent on tracks each day"
        series={[
          {
            name: "Crystals",
            color: "green",
            points: spend.days.map(({ day, spent }) => ({
              day,
              // A day with more refunds than spending has nothing to draw.
              value: Math.max(0, spent),
            })),
          },
        ]}
      />
      <p className="stormMuted">
        {recent.toLocaleString("en-US")} in 14 days.{" "}
        {spend.total.toLocaleString("en-US")} in{" "}
        {spend.days.at(-1)?.day.slice(0, 4)}.
      </p>
    </DataPanel>
  );
}

export function TracksOverview({
  data,
}: {
  readonly data: PerkTracksResponse;
}) {
  const { players, spend } = data;
  const firsts = TRACKS.map(({ id, name }) => ({
    key: id,
    label: name,
    value: players.filter(({ primary }) => primary === id).length,
    color: trackPaint(id),
  })).toSorted((a, b) => b.value - a.value);
  return (
    <TrackColors>
      <DataPanel
        title="Tracks"
        note="Bought with crystals, one level at a time"
        hasData
        flush
      >
        <TrackCards players={players} />
      </DataPanel>
      <div className="statsPerksPair">
        <DataPanel
          title="Which track people pick first"
          variant="minor"
          hasData={firsts.some(({ value }) => value > 0)}
        >
          <BarList rows={firsts} />
        </DataPanel>
        <Spend spend={spend} />
      </div>
      <DataPanel
        title="Who has what"
        variant="minor"
        hasData={players.length > 0}
      >
        <div className="statsHolders">
          <DataTable
            caption="Each player's track levels"
            columns={COLUMNS}
            rows={players}
            rowKey={({ player }) => player.uuid}
          />
        </div>
        <p className="stormMuted">{spread(players)}</p>
      </DataPanel>
    </TrackColors>
  );
}
