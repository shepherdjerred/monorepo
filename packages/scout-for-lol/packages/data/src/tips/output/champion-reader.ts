import type { Lane } from "#src/model/riot/lane.ts";
import {
  type VisibleGeneralTips,
  type VisibleTips,
  selectGeneralTips,
  selectMatchupTips,
} from "#src/tips/output/champion-select.ts";
import {
  type ChampionTipsFile,
  ChampionTipsFileSchema,
  type ChampionTipsIndex,
  ChampionTipsIndexSchema,
  CHAMPION_TIPS_INDEX_PATH,
  championTipsPath,
} from "#src/tips/output/champion-tips.ts";

/**
 * Reads the generated per-champion tips the way a page does: one champion at a
 * time. A hidden tip is never returned, and a set with fewer visible tips than
 * the minimum is hidden whole, like a stale one.
 */

export type ChampionTipsReader = {
  index: () => Promise<ChampionTipsIndex | null>;
  champion: (championKey: string) => Promise<ChampionTipsFile | null>;
  getChampionLaneTips: (input: {
    championKey: string;
    lane: Lane;
  }) => Promise<VisibleGeneralTips | null>;
  getMatchupTips: (input: {
    championKey: string;
    opponentKey: string;
    lane: Lane;
  }) => Promise<VisibleTips | null>;
};

export function createChampionTipsReader(
  directory: string,
): ChampionTipsReader {
  const cache = new Map<string, Promise<ChampionTipsFile | null>>();

  async function readFile(
    championKey: string,
  ): Promise<ChampionTipsFile | null> {
    const file = Bun.file(`${directory}/${championTipsPath(championKey)}`);
    return (await file.exists())
      ? ChampionTipsFileSchema.parse(await file.json())
      : null;
  }

  const champion = (championKey: string): Promise<ChampionTipsFile | null> => {
    const cached = cache.get(championKey);
    if (cached !== undefined) {
      return cached;
    }
    const loading = readFile(championKey);
    cache.set(championKey, loading);
    return loading;
  };

  return {
    index: async () => {
      const file = Bun.file(`${directory}/${CHAMPION_TIPS_INDEX_PATH}`);
      return (await file.exists())
        ? ChampionTipsIndexSchema.parse(await file.json())
        : null;
    },
    champion,
    getChampionLaneTips: async ({ championKey, lane }) =>
      selectGeneralTips(await champion(championKey), lane),
    getMatchupTips: async ({ championKey, opponentKey, lane }) =>
      selectMatchupTips(await champion(championKey), lane, opponentKey),
  };
}

export const committedChampionTips = createChampionTipsReader(
  `${import.meta.dir}/../generated`,
);
