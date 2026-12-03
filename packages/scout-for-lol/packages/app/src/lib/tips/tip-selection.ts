import type { Lane } from "@scout-for-lol/data";
import type { GeneratedTipReverse } from "@scout-for-lol/design-system/domain/tips/generated-tip-list";
import type {
  ChampionTipsFile,
  OutputCombo,
  OutputTip,
} from "@scout-for-lol/data/tips/output/champion-tips.ts";

/** The tips a matchup shows: the viewer's side, and the other side closed. */
export type MatchupTips = {
  tips: readonly OutputTip[];
  reverse?: GeneratedTipReverse;
};

/**
 * One champion in a matchup. `key` is the Data Dragon key, which names the
 * tips file and the opponent in the other side's sets. `file` is `undefined`
 * for a champion with no tips: the matrix is pruned to the champions played in
 * a lane.
 */
export type TipSide = {
  key: string;
  name: string;
  file: ChampionTipsFile | undefined;
};

/** Tips judged wrong and hidden stay out of every page. */
function shown(tips: readonly OutputTip[]): OutputTip[] {
  return tips.filter((tip) => tip.hidden !== true);
}

/** `side`'s tips for playing into `opponent` in a lane; none when it has no set. */
export function sideTips(
  side: TipSide,
  opponent: Pick<TipSide, "key">,
  lane: Lane,
): readonly OutputTip[] {
  const set = side.file?.matchups.find(
    (candidate) =>
      candidate.lane === lane && candidate.opponent === opponent.key,
  );
  return set === undefined ? [] : shown(set.tips);
}

/**
 * The tips for playing `champion` into `opponent` in a lane, with the other
 * side's tips beside them. Tips judged wrong and hidden stay out of both.
 * Undefined when neither side has a tip to show.
 */
export function matchupTips(options: {
  champion: TipSide;
  opponent: TipSide;
  lane: Lane;
}): MatchupTips | undefined {
  const { champion, opponent, lane } = options;
  const tips = sideTips(champion, opponent, lane);
  const reverseTips = sideTips(opponent, champion, lane);
  if (tips.length === 0 && reverseTips.length === 0) return undefined;
  return {
    tips,
    ...(reverseTips.length === 0
      ? {}
      : {
          reverse: {
            label: `Playing ${opponent.name} into ${champion.name}`,
            champion: opponent.key,
            tips: reverseTips,
          },
        }),
  };
}

/** A champion's general advice for a lane: its tips and its combos. */
export type GeneralTips = {
  lane: Lane;
  tips: readonly OutputTip[];
  combos: readonly OutputCombo[];
};

/**
 * What a champion's file says about playing it in `lane`. With no lane named,
 * the first set the file holds, which is the champion's main lane. Undefined
 * when the champion has no file, no set for the lane, or nothing to show.
 */
export function generalTips(
  file: ChampionTipsFile | undefined,
  lane: Lane | undefined,
): GeneralTips | undefined {
  const set =
    lane === undefined
      ? file?.general[0]
      : file?.general.find((candidate) => candidate.lane === lane);
  if (set === undefined) return undefined;
  const tips = shown(set.tips);
  return tips.length === 0 && set.combos.length === 0
    ? undefined
    : { lane: set.lane, tips, combos: set.combos };
}
