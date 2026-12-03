import type { Lane } from "#src/model/riot/lane.ts";
import type {
  ChampionTipsFile,
  OutputCombo,
  OutputTip,
} from "#src/tips/output/champion-tips.ts";
import { GENERAL_TIPS_MIN, MATCHUP_TIPS_MIN } from "#src/tips/schema.ts";

/**
 * Which of a champion's generated tips a page shows. A hidden tip is never
 * returned, and a set with fewer visible tips than the minimum is hidden whole.
 * Pure, so a server reader and a static page build choose the same tips.
 */

export type VisibleTips = {
  patch: string;
  tips: OutputTip[];
};

export type VisibleGeneralTips = VisibleTips & { combos: OutputCombo[] };

export const visibleTips = (tips: readonly OutputTip[]): OutputTip[] =>
  tips.filter((tip) => tip.hidden !== true);

/** The champion's general tips for a lane, or null when it has too few to show. */
export function selectGeneralTips(
  file: ChampionTipsFile | null,
  lane: Lane,
): VisibleGeneralTips | null {
  const set = file?.general.find((entry) => entry.lane === lane);
  if (file === null || set === undefined) {
    return null;
  }
  const tips = visibleTips(set.tips);
  return tips.length < GENERAL_TIPS_MIN
    ? null
    : { patch: file.patch, tips, combos: set.combos };
}

/** The champion's tips against one opponent in a lane, or null when it has too few to show. */
export function selectMatchupTips(
  file: ChampionTipsFile | null,
  lane: Lane,
  opponentKey: string,
): VisibleTips | null {
  const set = file?.matchups.find(
    (entry) => entry.lane === lane && entry.opponent === opponentKey,
  );
  if (file === null || set === undefined) {
    return null;
  }
  const tips = visibleTips(set.tips);
  return tips.length < MATCHUP_TIPS_MIN ? null : { patch: file.patch, tips };
}
