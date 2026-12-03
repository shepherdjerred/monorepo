import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { GeneratedTipList } from "@scout-for-lol/design-system/domain/tips/generated-tip-list";
import { GameFactProvider } from "@scout-for-lol/design-system/domain/tooltips/game-fact";
import { loadGameFact } from "@scout-for-lol/data/game-facts/client.ts";
import type { OutputTip } from "@scout-for-lol/data/tips/output/champion-tips.ts";
import { skipToken, useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import {
  SECTION_HEADING,
  TEXT_LINK,
} from "#src/components/live/live-classes.ts";
import type { LiveGameData } from "#src/lib/live/live-game.ts";
import {
  liveLaneLine,
  liveMatchupOf,
  liveMatchupTip,
  type LiveLaneLine,
  type LiveMatchup as LiveMatchupSides,
} from "#src/lib/live/live-matchup.ts";
import { matchupPath } from "#src/lib/matchup/matchup-path.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  useChampionTips,
  type ChampionTipsRead,
} from "#src/lib/tips/champion-tips-query.ts";
import type { MatchupOutput } from "#src/lib/matchup/matchup-page.ts";

/** The friend's lane: how it has gone, one tip, and the way to the Matchup page. */
export function LiveMatchupPanel(props: {
  matchup: LiveMatchupSides;
  line: LiveLaneLine | undefined;
  tip: OutputTip | undefined;
}) {
  const { matchup, line, tip } = props;
  return (
    <Panel asChild>
      <section aria-labelledby="matchup-h">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <h2 id="matchup-h" className={SECTION_HEADING}>
            The matchup
          </h2>
          <Link
            to={matchupPath(
              matchup.champion.championId,
              matchup.opponent.championId,
              matchup.lane,
            )}
            className={TEXT_LINK}
          >
            {`How to play ${matchup.champion.name} into ${matchup.opponent.name}`}
          </Link>
        </div>
        {line === undefined ? null : (
          <p className="mt-3 mb-0 font-display text-3xl leading-tight text-balance">
            {line.lead}
          </p>
        )}
        {line?.sub === undefined ? null : (
          <p className="mt-2 mb-0 text-scout-subtle">{line.sub}</p>
        )}
        {tip === undefined ? null : (
          <GameFactProvider loader={loadGameFact}>
            <GeneratedTipList className="mt-4" tips={[tip]} />
          </GameFactProvider>
        )}
      </section>
    </Panel>
  );
}

/**
 * What the panel shows from what was read: the lane's record when the lake has
 * lane results and the tip when the champion has one. A download that failed
 * reads as no tip, so the panel still shows the record; with neither it shows
 * nothing.
 */
export function LiveMatchupBody(props: {
  matchup: LiveMatchupSides;
  tips: ChampionTipsRead;
  record: { pending: boolean; data: MatchupOutput | undefined };
}) {
  const { matchup, tips, record } = props;
  if (tips.pending || record.pending) return null;
  const line = liveLaneLine(record.data);
  const tip = liveMatchupTip(matchup, tips.files[0]);
  return line === undefined && tip === undefined ? null : (
    <LiveMatchupPanel matchup={matchup} line={line} tip={tip} />
  );
}

/**
 * The matchup panel for a lobby. It reads the friend's champion's tips file and
 * the lane's record. Neither holds up the page, and a failure of either leaves
 * the panel with the other. A tips file that breaks its contract fails loudly.
 */
export function LiveMatchup(props: { game: LiveGameData }) {
  const matchup = liveMatchupOf(props.game);
  const trpc = useTRPC();
  const tips = useChampionTips(
    matchup === undefined ? [] : [matchup.champion.key],
  );
  const record = useQuery(
    trpc.consumerChampion.matchup.queryOptions(
      matchup === undefined
        ? skipToken
        : {
            championId: matchup.champion.championId,
            opponentChampionId: matchup.opponent.championId,
            lane: matchup.lane,
          },
      // The record only adds to the tip, so a failed read is not worth a wait.
      { retry: false },
    ),
  );
  return matchup === undefined ? null : (
    <LiveMatchupBody
      matchup={matchup}
      tips={tips}
      record={{ pending: record.isPending, data: record.data }}
    />
  );
}
