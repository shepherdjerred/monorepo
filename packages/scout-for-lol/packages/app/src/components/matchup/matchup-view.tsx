import { ServersUnavailable } from "#src/components/servers-unavailable.tsx";
import type { Lane } from "@scout-for-lol/data";
import {
  MatchupHero,
  type MatchupSide,
} from "#src/components/matchup/matchup-hero.tsx";
import {
  FriendsRecord,
  YourGames,
} from "#src/components/matchup/matchup-records.tsx";
import {
  LanePanel,
  NumbersSay,
} from "#src/components/matchup/matchup-lane.tsx";
import { MatchupShell } from "#src/components/matchup/matchup-shell.tsx";
import { laneFacts, laneModel } from "#src/lib/matchup/matchup-lane.ts";
import type { MatchupOutput } from "#src/lib/matchup/matchup-page.ts";
import type { PublicHero } from "#src/lib/matchup/public-matchup.ts";
import type { ReactNode } from "react";

/**
 * The viewer's and their friends' records, and the lane beside them. While the
 * lake has no lane data the answer is `unavailable` and there is nothing to
 * show here: no panel and no note.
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
  const lane = laneModel(matchup);
  const facts = laneFacts(matchup);
  const notice = <ServersUnavailable servers={matchup.servers} />;
  if (!hasYou && !hasFriends && lane === undefined) return notice;
  return (
    <>
      {notice}
      <div className="grid items-start gap-7 min-[1181px]:grid-cols-2">
        <div className="grid min-w-0 gap-7">
          {hasYou ? (
            <YourGames
              matchup={matchup}
              championId={props.championId}
              nowMs={props.nowMs}
            />
          ) : null}
          {hasFriends ? <FriendsRecord matchup={matchup} /> : null}
        </div>
        <div className="grid min-w-0 gap-7">
          {lane === undefined ? null : <LanePanel lane={lane} />}
          {facts.length === 0 ? null : <NumbersSay facts={facts} />}
        </div>
      </div>
    </>
  );
}

/** One champion against another in a lane: the hero, the records and the tips. */
export function MatchupView(props: {
  champion: MatchupSide;
  opponent: MatchupSide;
  lane: Lane;
  /** What the public meta says about the pair, when it holds a figure for it. */
  hero?: PublicHero | undefined;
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
        hero={props.hero}
      />
      {props.records}
      {props.tips}
    </MatchupShell>
  );
}
