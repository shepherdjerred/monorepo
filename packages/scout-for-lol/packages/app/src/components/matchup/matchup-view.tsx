import type { Lane } from "@scout-for-lol/data";
import {
  MatchupHero,
  type MatchupSide,
} from "#src/components/matchup/matchup-hero.tsx";
import {
  FriendsRecord,
  YourGames,
} from "#src/components/matchup/matchup-records.tsx";
import { MatchupShell } from "#src/components/matchup/matchup-shell.tsx";
import type { MatchupOutput } from "#src/lib/matchup/matchup-page.ts";
import type { ReactNode } from "react";

/**
 * The viewer's and their friends' records. While the lake has no lane data the
 * answer is `unavailable` and there is nothing to show here.
 */
export function MatchupRecords(props: {
  matchup: MatchupOutput;
  championId: number;
  nowMs: number;
}) {
  const { matchup } = props;
  if (matchup.status === "unavailable") return null;
  const hasYou = matchup.you.games > 0;
  const hasFriends = matchup.friends.games > 0;
  if (!hasYou && !hasFriends) return null;
  return (
    <div className="grid items-start gap-7 min-[1181px]:grid-cols-2">
      {hasYou ? (
        <YourGames
          matchup={matchup}
          championId={props.championId}
          nowMs={props.nowMs}
        />
      ) : null}
      {hasFriends ? <FriendsRecord matchup={matchup} /> : null}
    </div>
  );
}

/** One champion against another in a lane: the hero, the records and the tips. */
export function MatchupView(props: {
  champion: MatchupSide;
  opponent: MatchupSide;
  lane: Lane;
  /** The records, or the state that stands in for them while they load. */
  records: ReactNode;
  tips: ReactNode;
}) {
  return (
    <MatchupShell>
      <MatchupHero
        champion={props.champion}
        opponent={props.opponent}
        lane={props.lane}
      />
      {props.records}
      {props.tips}
    </MatchupShell>
  );
}
