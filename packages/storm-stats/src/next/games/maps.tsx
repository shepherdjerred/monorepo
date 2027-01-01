import type { ReactNode } from "react";
import {
  DataTable,
  Panel,
  StatTiles,
  Tooltip,
  type DataColumn,
} from "@shepherdjerred/storm-theme/react";
import {
  GAMES_API,
  MapsSchema,
  type MapRow,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import {
  GAME_CATALOG,
  mapName,
} from "@shepherdjerred/storm-stats/shared/next/games/catalog.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatDecimal,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatClock, stored } from "./format.ts";
import { PlayerCount } from "./match-parts.tsx";

/** How each match on a map ended, as one bar. The counts are its name. */
function Sides({ row }: { readonly row: MapRow }): ReactNode {
  const parts = [
    ...row.teamWins.toSorted((a, b) => b.team.localeCompare(a.team)),
    { team: "NONE", wins: row.noWinner },
  ].filter(({ wins }) => wins > 0);
  const text = parts
    .map(
      ({ team, wins }) =>
        `${team === "NONE" ? "No winner" : stored(team)} ${formatInt(wins)}`,
    )
    .join(", ");
  return (
    <Tooltip content={text} kind="label">
      <button type="button" className="gamesSides">
        {parts.map(({ team, wins }) => (
          <span key={team} data-team={team} style={{ flexGrow: wins }} />
        ))}
      </button>
    </Tooltip>
  );
}

const COLUMNS: readonly DataColumn<MapRow>[] = [
  {
    key: "map",
    header: "Map",
    rowHeader: true,
    cell: (row) => mapName(row.mapId),
  },
  {
    key: "matches",
    header: "Matches",
    align: "end",
    cell: (row) => formatInt(row.matches),
  },
  { key: "sides", header: "Who won", cell: (row) => <Sides row={row} /> },
  {
    key: "length",
    header: "Length",
    align: "end",
    cell: (row) => formatClock(row.averageDurationMs),
  },
  {
    key: "kills",
    header: "Kills per match",
    align: "end",
    cell: (row) => formatDecimal(row.killsPerMatch, 1),
  },
  {
    key: "best",
    header: "Most kills",
    cell: ({ mostKills }) =>
      mostKills === null ? (
        "–"
      ) : (
        <PlayerCount player={mostKills.player} count={mostKills.kills} />
      ),
  },
];

function highest(
  rows: readonly MapRow[],
  value: (row: MapRow) => number,
): string {
  const [best] = rows.toSorted((a, b) => value(b) - value(a));
  return best === undefined ? "–" : mapName(best.mapId);
}

function Chips({
  title,
  ids,
}: {
  readonly title: string;
  readonly ids: readonly string[];
}): ReactNode {
  return ids.length === 0 ? null : (
    <Panel title={title} variant="minor">
      <ul className="gamesChips">
        {ids.map((id) => (
          <li key={id}>{mapName(id)}</li>
        ))}
      </ul>
    </Panel>
  );
}

export function MapsSection(): ReactNode {
  const query = useApiQuery(GAMES_API.maps, MapsSchema);
  return (
    <QueryRegion query={query} label="Loading maps">
      {({ maps }) => {
        const played = new Set(maps.map(({ mapId }) => mapId));
        const often = maps.filter((row) => row.matches > 1);
        return (
          <>
            <Panel>
              <StatTiles
                items={[
                  {
                    key: "played",
                    value: `${formatInt(GAME_CATALOG.maps.filter(({ id }) => played.has(id)).length)} of ${formatInt(GAME_CATALOG.maps.length)}`,
                    label: "maps played",
                  },
                  {
                    key: "kills",
                    value: highest(maps, (row) => row.killsPerMatch),
                    label: "most kills per match",
                  },
                  {
                    key: "longest",
                    value: highest(maps, (row) => row.averageDurationMs),
                    label: "longest matches",
                  },
                ]}
              />
            </Panel>
            <Panel title="Which side wins on each map" variant="minor">
              <DataTable
                caption="Maps played more than once"
                columns={COLUMNS}
                rows={often}
                rowKey={(row) => row.mapId}
                empty="No map has been played twice yet."
              />
              <p className="stormMuted gamesNote">
                Grey is a draw or a match that ended early.
              </p>
            </Panel>
            <Chips
              title="Played once"
              ids={maps
                .filter((row) => row.matches === 1)
                .map(({ mapId }) => mapId)}
            />
            <Chips
              title="Not played yet"
              ids={GAME_CATALOG.maps
                .filter(({ id }) => !played.has(id))
                .map(({ id }) => id)}
            />
          </>
        );
      }}
    </QueryRegion>
  );
}
