import { ASSETS_DIR, IMG_DIR } from "#scripts/update-data-dragon-paths.ts";
import {
  ArenaAugmentsApiResponseSchema,
  rarityNumberToString,
  type ArenaAugmentCacheEntry,
} from "#scripts/update-data-dragon-schemas.ts";
import { buildAugmentNameCatalog } from "#scripts/augment-names.ts";
import type { AugmentNameCatalog } from "#src/data-dragon/augment-names-schema.ts";
import {
  downloadImagesInBatches,
  fetchWithRetry,
  getArenaAugmentsUrl,
  getCDragonAugmentNamesUrl,
} from "./http.ts";

// Riot match history still records these 15.23 Arena augments after they leave
// the current catalog. Keep their original names and icons in the pinned cache.
const HISTORICAL_ARENA_AUGMENT_VERSION = "15.23";
const HISTORICAL_ARENA_AUGMENT_IDS = [71, 250] as const;
// This client snapshot includes historical and cross-mode recorded IDs that
// the detailed Arena API omits. Retain it when the current patch advances.
const RETAINED_AUGMENT_NAMES_VERSION = "16.19";

export async function fetchAugmentNames(
  cdVersion: string,
): Promise<AugmentNameCatalog> {
  const versions = [...new Set([RETAINED_AUGMENT_NAMES_VERSION, cdVersion])];
  const snapshots: { version: string; data: unknown }[] = [];
  for (const version of versions) {
    const response = await fetchWithRetry(getCDragonAugmentNamesUrl(version));
    if (!response.ok) {
      throw new Error(
        `Failed to fetch augment names for ${version}: HTTP ${response.status.toString()}`,
      );
    }
    const data: unknown = await response.json();
    snapshots.push({ version, data });
  }
  return buildAugmentNameCatalog(snapshots);
}

export async function saveAugmentNames(
  catalog: AugmentNameCatalog,
): Promise<void> {
  await Bun.write(
    `${ASSETS_DIR}/augment-names.json`,
    JSON.stringify(catalog, null, 2),
  );
  console.log(
    `✓ Written augment-names.json (${Object.keys(catalog.augments).length.toString()} augments)`,
  );
}

export async function fetchAndSaveArenaAugments(cdVersion: string): Promise<{
  iconPaths: Set<string>;
  count: number;
}> {
  console.log("\nFetching Arena augments from CommunityDragon...");

  const response = await fetchWithRetry(getArenaAugmentsUrl(cdVersion));
  if (!response.ok) {
    throw new Error(
      `Failed to fetch Arena augments: ${String(response.status)} ${response.statusText}`,
    );
  }

  const data: unknown = await response.json();
  const parsed = ArenaAugmentsApiResponseSchema.parse(data);
  const historicalResponse = await fetchWithRetry(
    getArenaAugmentsUrl(HISTORICAL_ARENA_AUGMENT_VERSION),
  );
  if (!historicalResponse.ok) {
    throw new Error(
      `Failed to fetch historical Arena augments: ${String(historicalResponse.status)} ${historicalResponse.statusText}`,
    );
  }
  const historicalData: unknown = await historicalResponse.json();
  const historical = ArenaAugmentsApiResponseSchema.parse(historicalData);
  const historicalAugments = HISTORICAL_ARENA_AUGMENT_IDS.map((id) => {
    const augment = historical.augments.find(
      (candidate) => candidate.id === id,
    );
    if (augment === undefined) {
      throw new Error(`Historical Arena augment ${id.toString()} is missing`);
    }
    return augment;
  });

  const cache: Record<string, ArenaAugmentCacheEntry> = {};
  const iconPaths = new Set<string>();

  for (const augment of [...historicalAugments, ...parsed.augments]) {
    iconPaths.add(augment.iconLarge);
    iconPaths.add(augment.iconSmall);

    cache[augment.id.toString()] = {
      id: augment.id,
      apiName: augment.apiName,
      name: augment.name,
      desc: augment.desc,
      tooltip: augment.tooltip,
      iconLarge: augment.iconLarge,
      iconSmall: augment.iconSmall,
      rarity: rarityNumberToString(augment.rarity),
      dataValues: augment.dataValues ?? {},
      calculations: augment.calculations ?? {},
      type: "full",
    };
  }

  // Validate all upstream name snapshots before replacing either cache.
  const augmentNames = await fetchAugmentNames(cdVersion);

  await Bun.write(
    `${ASSETS_DIR}/arena-augments.json`,
    JSON.stringify(cache, null, 2),
  );
  console.log(
    `✓ Written arena-augments.json (${String(Object.keys(cache).length)} augments)`,
  );

  await saveAugmentNames(augmentNames);

  return { iconPaths, count: Object.keys(cache).length };
}

export async function downloadAugmentImages(
  communityDragonUrl: string,
  cdVersion: string,
): Promise<number> {
  console.log("\nDownloading augment icons from CommunityDragon...");

  const { iconPaths } = await fetchAndSaveArenaAugments(cdVersion);

  const augmentImages = [...iconPaths].map((iconPath) => {
    const filename = iconPath.split("/").pop() ?? "unknown.png";
    return {
      url: `${communityDragonUrl}/${iconPath}`,
      path: `${IMG_DIR}/augment/${filename}`,
      name: filename,
    };
  });

  if (augmentImages.length > 0) {
    await downloadImagesInBatches(augmentImages, 10);
    console.log(`✓ Downloaded ${String(augmentImages.length)} augment images`);
    return augmentImages.length;
  }
  console.log("  No augment icons found");
  return 0;
}
