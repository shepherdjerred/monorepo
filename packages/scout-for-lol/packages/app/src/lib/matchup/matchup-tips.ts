import type { Lane } from "@scout-for-lol/data";
import type { GeneratedTipReverse } from "@scout-for-lol/design-system/domain/tips/generated-tip-list";
import {
  ChampionTipsFileSchema,
  type ChampionTipsFile,
  type OutputTip,
} from "@scout-for-lol/data/tips/output/champion-tips.ts";

/** The tips a matchup shows: the viewer's side, and the other side closed. */
export type MatchupTips = {
  tips: readonly OutputTip[];
  reverse?: GeneratedTipReverse;
};

type Side = {
  /** Data Dragon key, which names the file and the opponent in the other's. */
  key: string;
  name: string;
  file: ChampionTipsFile | undefined;
};

const files = import.meta.glob<{ default: unknown }>(
  "../../../../data/src/tips/generated/champions/*.json",
);
const FILES_PREFIX = "../../../../data/src/tips/generated/champions";

/**
 * One champion's generated tips file. The matrix is pruned to the champions
 * played in a lane, so a champion with no file has no tips: `undefined`, not an
 * error. A file that does not match its schema is a broken contract and throws.
 */
export async function loadChampionTips(
  key: string,
): Promise<ChampionTipsFile | undefined> {
  const load = files[`${FILES_PREFIX}/${key}.json`];
  if (load === undefined) return undefined;
  const module = await load();
  const file = ChampionTipsFileSchema.parse(module.default);
  if (file.champion !== key) {
    throw new Error(`Tips file ${key}.json holds ${file.champion}`);
  }
  return file;
}

function sideTips(
  side: Side,
  opponent: Side,
  lane: Lane,
): readonly OutputTip[] {
  const set = side.file?.matchups.find(
    (candidate) =>
      candidate.lane === lane && candidate.opponent === opponent.key,
  );
  return set === undefined ? [] : set.tips.filter((tip) => tip.hidden !== true);
}

/**
 * The tips for playing `champion` into `opponent` in a lane, with the other
 * side's tips beside them. Tips judged wrong and hidden stay out of both.
 * Undefined when neither side has a tip to show.
 */
export function matchupTips(options: {
  champion: Side;
  opponent: Side;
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
