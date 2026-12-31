import type { ReactNode } from "react";
import { DataTable, type DataColumn } from "@shepherdjerred/storm-theme/react";
import type { MatchSummary } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { mapName } from "@shepherdjerred/storm-stats/shared/next/games/catalog.ts";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { matchHref } from "./address.ts";
import { formatClock, formatWhen } from "./format.ts";
import { MatchResult, People, PlayerCount } from "./match-parts.tsx";

function MapLink({ match }: { readonly match: MatchSummary }): ReactNode {
  return (
    <SiteLink href={matchHref(match.matchId)}>{mapName(match.mapId)}</SiteLink>
  );
}

function MostKills({ match }: { readonly match: MatchSummary }): ReactNode {
  return match.mostKills === null ? (
    "–"
  ) : (
    <PlayerCount
      player={match.mostKills.player}
      count={match.mostKills.kills}
    />
  );
}

const MATCH_COLUMNS: readonly DataColumn<MatchSummary>[] = [
  {
    key: "map",
    header: "Map",
    rowHeader: true,
    cell: (match) => <MapLink match={match} />,
  },
  {
    key: "won",
    header: "Won by",
    cell: (match) => <MatchResult match={match} />,
  },
  {
    key: "players",
    header: "Players",
    cell: (match) => <People match={match} />,
  },
  {
    key: "length",
    header: "Length",
    align: "end",
    cell: (match) => formatClock(match.durationMs),
  },
  {
    key: "kills",
    header: "Most kills",
    cell: (match) => <MostKills match={match} />,
  },
  {
    key: "when",
    header: "When",
    align: "end",
    cell: (match) => formatWhen(match.endedAt),
  },
];

/** A table where there is room, and stacked rows where there is not. */
export function LatestMatches({
  matches,
}: {
  readonly matches: readonly MatchSummary[];
}): ReactNode {
  return (
    <div className="gamesLatest">
      <div className="gamesLatestWide">
        <DataTable
          caption="Latest matches"
          columns={MATCH_COLUMNS}
          rows={matches}
          rowKey={(match) => match.matchId}
          empty="No matches yet."
        />
      </div>
      {matches.length === 0 ? (
        <p className="gamesLatestNarrow stormMuted">No matches yet.</p>
      ) : (
        <ul className="gamesMatches gamesLatestNarrow">
          {matches.map((match) => (
            <li key={match.matchId} className="gamesMatchStack">
              <b>
                <MapLink match={match} />
              </b>
              <MatchResult match={match} />
              <People match={match} />
              <b>{formatClock(match.durationMs)}</b>
              <span className="stormMuted">{formatWhen(match.endedAt)}</span>
              <span className="gamesMatchKills">
                <span className="stormMuted">Most kills</span>{" "}
                <MostKills match={match} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
