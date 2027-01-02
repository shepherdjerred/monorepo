import { useState, type ReactNode } from "react";
import { DataTable, type DataColumn } from "@shepherdjerred/storm-theme/react";
import {
  RwfMatchDetailResponseSchema,
  type RwfMatchPlayerView,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  GAMES_API,
  type GamePlayer,
  type MatchSummary,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import {
  kitName,
  mapName,
} from "@shepherdjerred/storm-stats/shared/next/games/catalog.ts";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { matchHref } from "./address.ts";
import { formatClock, stored } from "./format.ts";

/** A person and their number, such as a map's most kills. */
export function PlayerCount({
  player,
  count,
}: {
  readonly player: GamePlayer;
  readonly count: number;
}): ReactNode {
  return (
    <span className="gamesScore">
      <PlayerLink {...player} />
      <b>{formatInt(count)}</b>
    </span>
  );
}

export function Team({ team }: { readonly team: string }): ReactNode {
  return (
    <span className="gamesTeam" data-team={team.toUpperCase()}>
      {stored(team)}
    </span>
  );
}

/** Who won, or why nobody did. */
export function MatchResult({
  match,
}: {
  readonly match: Pick<MatchSummary, "winnerTeam" | "endReason">;
}): ReactNode {
  if (match.winnerTeam !== null) return <Team team={match.winnerTeam} />;
  return (
    <span className="stormMuted">
      {match.endReason === "DRAW" ? "Draw" : "Ended early"}
    </span>
  );
}

export function People({
  match,
}: {
  readonly match: Pick<MatchSummary, "humans" | "bots">;
}): ReactNode {
  return (
    <span>
      <b>{formatInt(match.humans)}</b>{" "}
      <span className="stormMuted">
        and {formatInt(match.bots)} {match.bots === 1 ? "bot" : "bots"}
      </span>
    </span>
  );
}

function CopyMatchLink({ matchId }: { readonly matchId: string }): ReactNode {
  const [message, setMessage] = useState("");
  async function copy() {
    const link = new URL(matchHref(matchId), location.origin).href;
    try {
      await navigator.clipboard.writeText(link);
      setMessage("Copied");
    } catch {
      // Without clipboard access the reader copies the address themselves.
      setMessage(link);
    }
  }
  return (
    <p className="gamesCopy">
      <button
        type="button"
        className="statsButton"
        onClick={() => {
          void copy();
        }}
      >
        Copy link to this match
      </button>
      <span role="status">{message}</span>
    </p>
  );
}

type Line = RwfMatchPlayerView;

const number = (
  key: string,
  header: string,
  cell: (line: Line) => ReactNode,
): DataColumn<Line> => ({ key, header, align: "end", cell });

const COLUMNS: readonly DataColumn<Line>[] = [
  {
    key: "player",
    header: "Player",
    rowHeader: true,
    cell: (line) =>
      line.uuid === null ? (
        <span>
          {line.name} <span className="stormMuted">(bot)</span>
        </span>
      ) : (
        <PlayerLink
          uuid={line.uuid}
          name={line.name}
          skinHash={line.skinHash}
        />
      ),
  },
  { key: "team", header: "Team", cell: (line) => <Team team={line.team} /> },
  {
    key: "kit",
    header: "Kit",
    cell: (line) => (line.kit === null ? "–" : kitName(line.kit)),
  },
  { key: "result", header: "Result", cell: (line) => stored(line.outcome) },
  number("kills", "Kills", (line) => formatInt(line.kills)),
  number("assists", "Assists", (line) => formatInt(line.assists)),
  number("deaths", "Deaths", (line) => formatInt(line.deaths)),
  number("damage", "Damage", (line) => formatInt(line.damageDealt)),
  number("armed", "Armed", (line) => formatInt(line.arms)),
  number("defused", "Defused", (line) => formatInt(line.defuses)),
  number("accuracy", "Accuracy", (line) =>
    line.shotsFired === 0
      ? "–"
      : formatPercent((line.shotsHit / line.shotsFired) * 100, 0),
  ),
  number("alive", "Alive", (line) => formatClock(line.timeAliveMs)),
  number("credits", "Credits", (line) => formatInt(line.creditsPaid)),
];

/** One match's scoreboard, loaded when it is shown. */
export function Scoreboard({
  matchId,
}: {
  readonly matchId: string;
}): ReactNode {
  const query = useApiQuery(
    GAMES_API.match.replace(":id", encodeURIComponent(matchId)),
    RwfMatchDetailResponseSchema,
  );
  return (
    <QueryRegion query={query} label="Loading the scoreboard">
      {(match) => (
        <>
          <p className="gamesScoreboardHead">
            <b>{mapName(match.mapId)}</b>
            <MatchResult match={match} />
            <span>Length {formatClock(match.durationMs)}</span>
          </p>
          <DataTable
            caption={`Scoreboard, ${mapName(match.mapId)}`}
            columns={COLUMNS}
            rows={match.players}
            rowKey={(line) => `${line.team} ${line.name}`}
            empty="No player scores were saved for this match."
          />
          <CopyMatchLink matchId={match.matchId} />
        </>
      )}
    </QueryRegion>
  );
}
