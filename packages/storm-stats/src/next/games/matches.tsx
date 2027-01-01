import { useState, type ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";
import {
  BOARD_SIZE,
  type MinigamesQuery,
} from "@shepherdjerred/storm-stats/shared/minigames.ts";
import {
  GAMES_API,
  MatchListSchema,
  type MatchSummary,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { mapName } from "@shepherdjerred/storm-stats/shared/next/games/catalog.ts";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { apiAddress, gamesHref } from "./address.ts";
import { formatClock, formatWhen } from "./format.ts";
import { MatchResult, People, Scoreboard } from "./match-parts.tsx";
import { Pager } from "./pager.tsx";

function MatchRow({ match }: { readonly match: MatchSummary }): ReactNode {
  // The scoreboard is asked for only once its row has been opened.
  const [opened, setOpened] = useState(false);
  return (
    <li>
      <details
        onToggle={(event) => {
          if (event.currentTarget.open) setOpened(true);
        }}
      >
        <summary>
          <b>{mapName(match.mapId)}</b>
          <MatchResult match={match} />
          <People match={match} />
          <b>{formatClock(match.durationMs)}</b>
          <span className="stormMuted">{formatWhen(match.endedAt)}</span>
        </summary>
        {opened ? (
          <div className="gamesMatchBody">
            <Scoreboard matchId={match.matchId} />
          </div>
        ) : null}
      </details>
    </li>
  );
}

export function MatchesSection({
  query,
}: {
  readonly query: MinigamesQuery;
}): ReactNode {
  const page = query.matchPage ?? 1;
  const request = useApiQuery(
    apiAddress(GAMES_API.matches, { matchPage: page }),
    MatchListSchema,
    "public",
    { keepPreviousData: true },
  );
  return (
    <QueryRegion query={request} label="Loading matches">
      {({ matches, total }) => (
        <Panel title="Matches" note="Open one for its scoreboard">
          {matches.length === 0 ? (
            <EmptyState>No matches on this page.</EmptyState>
          ) : (
            <ul className="gamesMatches">
              {matches.map((match) => (
                <MatchRow key={match.matchId} match={match} />
              ))}
            </ul>
          )}
          <Pager
            label="Pages of matches"
            page={page}
            total={total}
            size={BOARD_SIZE}
            href={(next) => gamesHref("matches", { ...query, matchPage: next })}
          />
        </Panel>
      )}
    </QueryRegion>
  );
}
