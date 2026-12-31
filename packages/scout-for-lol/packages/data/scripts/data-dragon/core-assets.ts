import {
  ASSETS_DIR,
  IMG_DIR,
  BASE_URL,
} from "#scripts/update-data-dragon-paths.ts";
import {
  HistoricalRuneAssetSchema,
  RuneTreeSchema,
} from "#src/data-dragon/runes.ts";
import type {
  SummonerData,
  ItemData,
  RuneTreeData,
} from "#scripts/update-data-dragon-schemas.ts";
import { generateAbilityFactsAssets } from "#scripts/ability-facts.ts";
import {
  downloadAsset,
  downloadImage,
  downloadImagesInBatches,
  fetchWithRetry,
  getCDragonChampionBinUrl,
} from "./http.ts";

// Match-V5 can retain runes after Riot removes them from the current patch.
const HISTORICAL_RUNE_VERSION = "14.24.1";
const HISTORICAL_RUNE_IDS = [8138] as const;

const LANE_ICON_MAP: Record<string, string> = {
  top: "icon-position-top.png",
  jungle: "icon-position-jungle.png",
  middle: "icon-position-middle.png",
  adc: "icon-position-bottom.png",
  support: "icon-position-utility.png",
};

/**
 * Regenerate `assets/ability-facts/{Key}.json` for every (non-Classic)
 * champion from the freshly written Data Dragon champion files plus each
 * champion's CommunityDragon bin. Throws (non-zero exit) when any champion
 * fails to fetch or parse.
 */
export async function generateAbilityFacts(
  cdVersion: string,
  championNames: string[],
): Promise<void> {
  console.log("\nGenerating ability-facts assets from CommunityDragon bins...");
  await generateAbilityFactsAssets({
    championKeys: championNames,
    assetsDir: ASSETS_DIR,
    fetchBin: async (championKey) => {
      const response = await fetchWithRetry(
        getCDragonChampionBinUrl(cdVersion, championKey),
      );
      if (!response.ok) {
        throw new Error(
          `Failed to fetch champion bin for ${championKey}: HTTP ${String(response.status)} ${response.statusText}`,
        );
      }
      const data: unknown = await response.json();
      return data;
    },
  });
  console.log(
    `✓ Generated ability facts for ${String(championNames.length)} champions`,
  );
}

export async function writeJsonAssets(
  summoner: SummonerData,
  items: ItemData,
  runes: RuneTreeData,
  version: string,
): Promise<void> {
  console.log("\nWriting JSON assets to disk...");

  await Bun.write(
    `${ASSETS_DIR}/summoner.json`,
    JSON.stringify(summoner, null, 2),
  );
  console.log("✓ Written summoner.json");

  await Bun.write(`${ASSETS_DIR}/item.json`, JSON.stringify(items, null, 2));
  console.log("✓ Written item.json");

  await Bun.write(
    `${ASSETS_DIR}/runesReforged.json`,
    JSON.stringify(runes, null, 2),
  );
  console.log("✓ Written runesReforged.json");

  await Bun.write(
    `${ASSETS_DIR}/version.json`,
    JSON.stringify({ version }, null, 2),
  );
  console.log("✓ Written version.json");
}

export async function downloadSummonerSpellImages(
  version: string,
  summoner: SummonerData,
): Promise<number> {
  console.log("\nDownloading summoner spell images...");
  const spellImages = Object.entries(summoner.data).map(
    ([spellName, spell]) => ({
      url: `${BASE_URL}/cdn/${version}/img/spell/${spell.image.full}`,
      path: `${IMG_DIR}/spell/${spell.image.full}`,
      name: spellName,
    }),
  );
  await downloadImagesInBatches(spellImages, 5);
  console.log(
    `✓ Downloaded ${String(spellImages.length)} summoner spell images`,
  );
  return spellImages.length;
}

export async function downloadItemImages(
  version: string,
  items: ItemData,
): Promise<number> {
  console.log("\nDownloading item images...");
  const itemImages = Object.keys(items.data).map((itemId) => ({
    url: `${BASE_URL}/cdn/${version}/img/item/${itemId}.png`,
    path: `${IMG_DIR}/item/${itemId}.png`,
    name: itemId,
  }));
  await downloadImagesInBatches(itemImages, 20);
  console.log(`✓ Downloaded ${String(itemImages.length)} item images`);
  return itemImages.length;
}

export async function downloadChampionImages(
  version: string,
  championNames: string[],
): Promise<number> {
  console.log("\nDownloading champion portraits...");
  const championImages = championNames.map((championName) => ({
    url: `${BASE_URL}/cdn/${version}/img/champion/${championName}.png`,
    path: `${IMG_DIR}/champion/${championName}.png`,
    name: championName,
  }));
  await downloadImagesInBatches(championImages, 20);
  console.log(`✓ Downloaded ${String(championImages.length)} champion images`);
  return championImages.length;
}

/**
 * Download every champion's per-champion Data Dragon JSON. Hard-fails when
 * ANY champion fails: a skipped download would leave the PREVIOUS version's
 * file on disk, and downstream steps (ability-facts generation in
 * particular) would silently combine that stale file with the new version's
 * CommunityDragon bins — publishing mixed-version facts.
 */
export async function downloadChampionData(
  version: string,
  championNames: string[],
): Promise<number> {
  console.log("\nDownloading individual champion data files...");
  let championDataCount = 0;
  const failedChampions: string[] = [];
  for (const championName of championNames) {
    try {
      const url = `${BASE_URL}/cdn/${version}/data/en_US/champion/${championName}.json`;
      const response = await fetchWithRetry(url);
      if (!response.ok) {
        throw new Error(
          `HTTP ${String(response.status)} ${response.statusText}`,
        );
      }
      const data: unknown = await response.json();
      await Bun.write(
        `${ASSETS_DIR}/champion/${championName}.json`,
        JSON.stringify(data, null, 2),
      );
      championDataCount++;
      if (championDataCount % 20 === 0) {
        console.log(
          `  Downloaded ${String(championDataCount)}/${String(championNames.length)} champion data files...`,
        );
      }
    } catch (error) {
      console.error(
        `  ❌ Failed to download champion data for ${championName}: ${String(error)}`,
      );
      failedChampions.push(championName);
    }
  }
  if (failedChampions.length > 0) {
    throw new Error(
      `update-data-dragon: champion data downloads failed for ${String(failedChampions.length)} champion(s): ${failedChampions.join(", ")} — aborting so stale files are never mixed with new-version data`,
    );
  }
  console.log(`✓ Downloaded ${String(championDataCount)} champion data files`);
  return championDataCount;
}

export async function downloadRuneImages(runes: RuneTreeData): Promise<number> {
  console.log("\nDownloading rune icons...");
  const runeImages: { url: string; path: string; name: string }[] = [];
  for (const tree of runes) {
    const treeIconFilename =
      tree.icon.split("/").pop() ?? `tree_${String(tree.id)}.png`;
    runeImages.push({
      url: `https://ddragon.leagueoflegends.com/cdn/img/${tree.icon}`,
      path: `${IMG_DIR}/rune/${treeIconFilename}`,
      name: tree.name,
    });

    for (const slot of tree.slots) {
      for (const rune of slot.runes) {
        const runeIconFilename =
          rune.icon.split("/").pop() ?? `rune_${String(rune.id)}.png`;
        runeImages.push({
          url: `https://ddragon.leagueoflegends.com/cdn/img/${rune.icon}`,
          path: `${IMG_DIR}/rune/${runeIconFilename}`,
          name: rune.name,
        });
      }
    }
  }
  await downloadImagesInBatches(runeImages, 20);
  console.log(`✓ Downloaded ${String(runeImages.length)} rune images`);
  return runeImages.length;
}

export async function downloadHistoricalRuneAssets(): Promise<number> {
  const archive = await downloadAsset(
    HISTORICAL_RUNE_VERSION,
    "runesReforged.json",
    RuneTreeSchema,
  );
  const archivedRunes = archive.flatMap((tree) =>
    tree.slots.flatMap((slot, slotIndex) =>
      slot.runes.map((rune) => ({
        ...rune,
        treeId: tree.id,
        treeName: tree.name,
        slot: slotIndex,
      })),
    ),
  );
  const runes = HISTORICAL_RUNE_IDS.map((id) => {
    const rune = archivedRunes.find((candidate) => candidate.id === id);
    if (rune === undefined) {
      throw new Error(`Historical rune ${id.toString()} is missing`);
    }
    return rune;
  });
  const cache = HistoricalRuneAssetSchema.parse({
    sourceVersion: HISTORICAL_RUNE_VERSION,
    runes,
  });
  await Bun.write(
    `${ASSETS_DIR}/historical-runes.json`,
    JSON.stringify(cache, null, 2),
  );
  for (const rune of cache.runes) {
    const filename = rune.icon.split("/").at(-1);
    if (filename === undefined) {
      throw new Error(`Historical rune ${rune.id.toString()} has no icon`);
    }
    await downloadImage(
      `${BASE_URL}/cdn/img/${rune.icon}`,
      `${IMG_DIR}/rune/${filename}`,
    );
  }
  console.log(`✓ Cached ${String(cache.runes.length)} historical runes`);
  return cache.runes.length;
}

export async function downloadLaneImages(
  positionsUrl: string,
): Promise<number> {
  console.log("\nDownloading lane position icons from CommunityDragon...");
  const laneImages = Object.entries(LANE_ICON_MAP).map(([lane, filename]) => ({
    url: `${positionsUrl}/${filename}`,
    path: `${IMG_DIR}/lane/${lane}.png`,
    name: lane,
  }));
  await downloadImagesInBatches(laneImages, 5);
  console.log(`✓ Downloaded ${String(laneImages.length)} lane position icons`);
  return laneImages.length;
}
