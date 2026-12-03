import type { ReactNode } from "react";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { GameSentenceRow } from "@scout-for-lol/design-system/domain/rows/game-sentence-row";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { matchPath } from "#src/lib/compare/compare-paths.ts";
import {
  aheadLine,
  recentRow,
  recordLead,
  type MatchupData,
  type MatchupRecentGame,
  type MatchupTally,
} from "#src/lib/matchup/matchup-page.ts";

const HEADING = "m-0 font-display text-2xl leading-tight font-bold";
const LEAD = "mt-3 mb-0 font-display text-3xl leading-tight text-balance";
const SUB = "mt-2 mb-0 text-scout-subtle";

function Record(props: {
  heading: string;
  id: string;
  tally: MatchupTally;
  who: "you" | "friends";
  children?: ReactNode;
}) {
  const ahead = aheadLine(props.tally);
  return (
    <Panel asChild>
      <section aria-labelledby={props.id}>
        <h2 id={props.id} className={HEADING}>
          {props.heading}
        </h2>
        <p className={LEAD}>{recordLead(props.tally, props.who)}</p>
        {ahead === undefined ? null : <p className={SUB}>{ahead}</p>}
        {props.children}
      </section>
    </Panel>
  );
}

/** One of the viewer's games in the matchup, opening that game on its Match page. */
function YourGame(props: {
  game: MatchupRecentGame;
  championId: number;
  nowMs: number;
}) {
  const link = useSpaLink(matchPath(props.game.playerId, props.game.matchId));
  return (
    <GameSentenceRow
      {...recentRow(props.game, props.championId, props.nowMs)}
      href={link.href}
      onClick={link.onClick}
    />
  );
}

/** The viewer's record in the matchup and their newest games in it. */
export function YourGames(props: {
  matchup: MatchupData;
  championId: number;
  nowMs: number;
}) {
  const { matchup } = props;
  return (
    <Record heading="Your games" id="yours-h" tally={matchup.you} who="you">
      <ol className="m-0 mt-4 grid list-none gap-0.5 p-0 sm:-mx-3.5">
        {matchup.recent.map((game) => (
          <li key={game.matchId}>
            <YourGame
              game={game}
              championId={props.championId}
              nowMs={props.nowMs}
            />
          </li>
        ))}
      </ol>
    </Record>
  );
}

/** The record of everyone else in scope, one game per person and match. */
export function FriendsRecord(props: { matchup: MatchupData }) {
  return (
    <Record
      heading="Friends"
      id="friends-h"
      tally={props.matchup.friends}
      who="friends"
    />
  );
}
