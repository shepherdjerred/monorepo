import { getChampionById } from "@scout-for-lol/data/model/riot/champion-registry.ts";
import type { Lane } from "@scout-for-lol/data/model/riot/lane.ts";
import type { MetaRole } from "@scout-for-lol/data/meta/meta-serving.ts";
import {
  selectGeneralTips,
  selectMatchupTips,
} from "@scout-for-lol/data/tips/output/champion-select.ts";
import type {
  ChampionTipsFile,
  OutputTip,
} from "@scout-for-lol/data/tips/output/champion-tips.ts";
import { roleLabel } from "#src/lib/champion-meta/snapshot.ts";

/**
 * The generated tips the public champion and matchup pages show, chosen at
 * build time from the committed per-champion files. A page shows nothing for a
 * champion and lane that have no tips: the matrix is pruned, so a missing file
 * or set is expected.
 */

/** Reads one champion's tips file by Data Dragon key; null when there is none. */
export type TipsSource = (
  championKey: string,
) => Promise<ChampionTipsFile | null>;

/** Tips shown before "See all N tips". */
export const TIPS_SHOWN = 3;

const ROLE_LANES: Record<MetaRole, Lane> = {
  TOP: "top",
  JUNGLE: "jungle",
  MIDDLE: "middle",
  BOTTOM: "adc",
  UTILITY: "support",
};

export function laneOfRole(role: MetaRole): Lane {
  return ROLE_LANES[role];
}

/** The Data Dragon key the tips files are named by; an unknown champion is a broken snapshot. */
export function tipsKeyOf(championId: number): string {
  const entry = getChampionById(championId);
  if (entry === undefined) {
    throw new Error(`Champion ${championId.toString()} is not in the registry`);
  }
  return entry.key;
}

export type ChampionTipsModel = {
  /** "Playing Ahri in mid". */
  heading: string;
  /** The first few, shown in place. */
  shown: OutputTip[];
  /** The rest, behind "See all N tips". */
  more: OutputTip[];
  /** "See all 5 tips"; null when everything is shown. */
  allLabel: string | null;
};

/** The champion page's block: null when the champion has no tips in this role. */
export async function championTipsModel(input: {
  source: TipsSource;
  championId: number;
  championName: string;
  role: MetaRole;
}): Promise<ChampionTipsModel | null> {
  const { source, championId, championName, role } = input;
  const general = selectGeneralTips(
    await source(tipsKeyOf(championId)),
    laneOfRole(role),
  );
  if (general === null) {
    return null;
  }
  const more = general.tips.slice(TIPS_SHOWN);
  return {
    heading: `Playing ${championName} in ${roleLabel(role).toLowerCase()}`,
    shown: general.tips.slice(0, TIPS_SHOWN),
    more,
    allLabel:
      more.length === 0
        ? null
        : `See all ${general.tips.length.toString()} tips`,
  };
}

export type MatchupTipsModel = {
  /** This side's tips; null when this side has none. */
  tips: OutputTip[] | null;
  /** The other side's tips, for the native disclosure. */
  reverse: {
    /** "Playing Syndra into Ahri". */
    label: string;
    /** The other side's Data Dragon key, for its portrait. */
    championKey: string;
    tips: OutputTip[];
  } | null;
};

/**
 * The matchup page's tips: the page champion's side and, when the other
 * champion has tips for the same pair, theirs. Null when neither side has any.
 */
export async function matchupTipsModel(input: {
  source: TipsSource;
  champion: { id: number; name: string };
  opponent: { id: number; name: string };
  role: MetaRole;
}): Promise<MatchupTipsModel | null> {
  const { source, champion, opponent, role } = input;
  const lane = laneOfRole(role);
  const championKey = tipsKeyOf(champion.id);
  const opponentKey = tipsKeyOf(opponent.id);
  const own = selectMatchupTips(await source(championKey), lane, opponentKey);
  const other = selectMatchupTips(await source(opponentKey), lane, championKey);
  if (own === null && other === null) {
    return null;
  }
  return {
    tips: own?.tips ?? null,
    reverse:
      other === null
        ? null
        : {
            label: `Playing ${opponent.name} into ${champion.name}`,
            championKey: opponentKey,
            tips: other.tips,
          },
  };
}
