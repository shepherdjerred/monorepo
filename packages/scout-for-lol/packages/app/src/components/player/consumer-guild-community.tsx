import { useState } from "react";
import { Link } from "react-router";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

type Overview = RouterOutputs["consumerGuild"]["overview"];

function MatchRelationList(props: {
  title: string;
  rows: Overview["insights"]["recentlyPlayedWith"];
  playerId: number;
}) {
  const rows = props.rows
    .filter((row) => row.playerId === props.playerId)
    .slice(0, 12);
  return (
    <div>
      <h4 className="font-medium">{props.title}</h4>
      {rows.length === 0 ? (
        <p className="text-sm text-scout-subtle">
          No shared matches in this period. Try a longer time window.
        </p>
      ) : (
        <ul className="mt-2 space-y-1 text-sm">
          {rows.map((row) => (
            <li
              key={row.key}
              className="flex flex-wrap justify-between gap-2 rounded border p-2"
            >
              <span>
                {row.guildPlayerId === null ? (
                  row.name
                ) : (
                  <Link
                    className="hover:underline"
                    to={`/players/${row.guildPlayerId.toString()}`}
                  >
                    {row.name}
                  </Link>
                )}
                {row.guildPlayerId !== null && (
                  <span className="ml-1 text-xs text-scout-brand">
                    Guildmate
                  </span>
                )}
              </span>
              <span className="text-scout-subtle">
                {row.games.toString()} games · {row.wins.toString()}W ·{" "}
                <Link
                  className="hover:underline"
                  to={`/players/${props.playerId.toString()}/matches/${encodeURIComponent(row.lastMatchId)}`}
                >
                  last match
                </Link>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function PeopleTab(props: {
  overview: {
    players: Overview["players"];
    insights: Pick<
      Overview["insights"],
      "recentlyPlayedWith" | "rivalries" | "pairs"
    >;
  };
}) {
  const [playerId, setPlayerId] = useState<number | null>(null);
  const selected = playerId ?? props.overview.players[0]?.id;
  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <label htmlFor="community-player" className="text-sm font-medium">
          Explore a guild player
        </label>
        <select
          id="community-player"
          name="playerId"
          className="block rounded border border-scout-border bg-scout-surface p-2 text-sm"
          value={selected ?? ""}
          onChange={(event) => {
            setPlayerId(Number(event.target.value));
          }}
        >
          {props.overview.players.map((player) => (
            <option key={player.id} value={player.id}>
              {player.alias}
            </option>
          ))}
        </select>
      </div>
      {selected !== undefined && (
        <div className="grid gap-4 md:grid-cols-2">
          <MatchRelationList
            title="Recently played with"
            rows={props.overview.insights.recentlyPlayedWith}
            playerId={selected}
          />
          <MatchRelationList
            title="Rivalry records"
            rows={props.overview.insights.rivalries}
            playerId={selected}
          />
        </div>
      )}
      <p className="text-xs text-scout-subtle">
        Meetings are inferred from recorded match teams, not premade-party
        membership. Untracked opponents appear only after two meetings.
      </p>
      <div>
        <h4 className="font-medium">Teammate pairs · 3+ shared games</h4>
        <div className="mt-2 grid gap-2 md:grid-cols-2">
          {props.overview.insights.pairs
            .filter((pair) => pair.games >= 3)
            .slice(0, 20)
            .map((pair) => {
              const first = props.overview.players.find(
                (player) => player.id === pair.firstId,
              );
              const second = props.overview.players.find(
                (player) => player.id === pair.secondId,
              );
              return (
                <p
                  key={`${pair.firstId.toString()}:${pair.secondId.toString()}`}
                  className="rounded border p-2 text-sm"
                >
                  {first?.alias ?? "Unknown"} + {second?.alias ?? "Unknown"} ·{" "}
                  {pair.wins.toString()}/{pair.games.toString()} wins
                </p>
              );
            })}
        </div>
        {props.overview.insights.pairs.every((pair) => pair.games < 3) && (
          <p className="text-sm text-scout-subtle">
            No pairs have three recorded shared games yet.
          </p>
        )}
      </div>
    </div>
  );
}
