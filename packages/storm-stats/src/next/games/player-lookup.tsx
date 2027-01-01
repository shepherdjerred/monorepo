import { useState, type ReactNode } from "react";
import { BarList, Panel, Select } from "@shepherdjerred/storm-theme/react";
import {
  GAMES_API,
  PlayerLookupSchema,
  type GamePlayer,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import {
  kitName,
  mapName,
} from "@shepherdjerred/storm-stats/shared/next/games/catalog.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatCount,
  formatDecimal,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatClock } from "./format.ts";

function Lookup({ player }: { readonly player: GamePlayer }): ReactNode {
  const query = useApiQuery(
    GAMES_API.player.replace(":id", encodeURIComponent(player.uuid)),
    PlayerLookupSchema,
  );
  return (
    <QueryRegion query={query} label="Loading the player">
      {({ kits, maps, perMatch, scoreboards }) => (
        <>
          <div className="gamesColumns gamesColumnsThree">
            <div>
              <h3>Kits</h3>
              <BarList
                rows={kits.map(({ kit, matches }) => ({
                  key: kit,
                  label: kitName(kit),
                  value: matches,
                }))}
              />
            </div>
            <div>
              <h3>Maps</h3>
              <BarList
                rows={maps.map(({ mapId, matches }) => ({
                  key: mapId,
                  label: mapName(mapId),
                  value: matches,
                }))}
              />
            </div>
            <div>
              <h3>Per match</h3>
              <dl className="gamesFacts">
                <dt>Kills</dt>
                <dd>{formatDecimal(perMatch.kills, 1)}</dd>
                <dt>Assists</dt>
                <dd>{formatDecimal(perMatch.assists, 1)}</dd>
                <dt>Damage dealt</dt>
                <dd>{formatInt(perMatch.damageDealt)}</dd>
                <dt>Damage taken</dt>
                <dd>{formatInt(perMatch.damageTaken)}</dd>
                <dt>Time alive</dt>
                <dd>{formatClock(perMatch.timeAliveMs)}</dd>
              </dl>
            </div>
          </div>
          <p className="stormMuted gamesNote gamesFootnote">
            From {formatCount(scoreboards, "saved scoreboard")}.
            <PlayerLink {...player} />
          </p>
        </>
      )}
    </QueryRegion>
  );
}

/** One person's Search and Destroy at a glance. */
export function PlayerLookup({
  players,
  preferred,
}: {
  readonly players: readonly GamePlayer[];
  /** The `player` of the address: an id or part of a name. */
  readonly preferred: string | undefined;
}): ReactNode {
  const [chosen, setChosen] = useState<string>();
  const wanted = preferred?.toLowerCase();
  const player =
    players.find(({ uuid }) => uuid === chosen) ??
    players.find(
      ({ uuid, name }) =>
        wanted !== undefined &&
        (uuid === wanted || name.toLowerCase().includes(wanted)),
    ) ??
    players[0];
  if (player === undefined) return null;
  return (
    <Panel title="Look up a player" variant="minor">
      <Select
        label="Player"
        value={player.uuid}
        options={players.map(({ uuid, name }) => ({
          value: uuid,
          label: name,
        }))}
        onChange={setChosen}
      />
      <Lookup player={player} />
    </Panel>
  );
}
