import { z } from "zod";
import {
  ASSETS_DIR,
  IMG_DIR,
  BASE_URL,
  MAX_LOADING_SCREEN_IMAGE_BYTES,
  MAX_SPLASH_IMAGE_BYTES,
} from "#scripts/update-data-dragon-paths.ts";
import {
  ChampionListSchema,
  CDragonChampionSchema,
  type ChampionListData,
  type CDragonChampion,
} from "#scripts/update-data-dragon-schemas.ts";
import { backgroundPngWithinBudget } from "#scripts/background-png.ts";
import {
  assertFileSizeAtMost,
  downloadImage,
  fetchWithRetry,
  getCDragonCenteredSplashUrl,
  getCDragonChampionJsonUrl,
  resolveCDragonAssetUrl,
} from "./http.ts";

const CLASSIC_BACKGROUND_PATH = `${IMG_DIR}/background/classic-jade.png`;

export type ClassicDiscovery = {
  entry: ChampionListData["data"][string];
  cdragon: CDragonChampion;
  isNew: boolean;
};

export async function downloadClassicBackground(
  cdVersion: string,
): Promise<void> {
  const classicBackgroundUrl = `https://raw.communitydragon.org/${cdVersion}/game/assets/ux/loadingscreen/jade.png`;
  console.log(
    `\nDownloading League Classic loading-screen background from ${classicBackgroundUrl}...`,
  );
  const response = await fetchWithRetry(classicBackgroundUrl);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch image ${classicBackgroundUrl}: ${String(response.status)}`,
    );
  }
  const background = await backgroundPngWithinBudget(
    new Uint8Array(await response.arrayBuffer()),
    MAX_SPLASH_IMAGE_BYTES,
  );
  await Bun.write(CLASSIC_BACKGROUND_PATH, background);
  assertFileSizeAtMost(
    CLASSIC_BACKGROUND_PATH,
    MAX_SPLASH_IMAGE_BYTES,
    "League Classic loading-screen background",
  );
  console.log("✓ Downloaded League Classic loading-screen background");
}

export function validateClassicMetadata(
  modernEntry: ChampionListData["data"][string],
  cdragon: CDragonChampion,
): void {
  const modernId = Number(modernEntry.key);
  const classicId = 60_000 + modernId;
  if (
    cdragon.id !== classicId ||
    cdragon.relatedPrimeItemId !== modernId ||
    cdragon.name !== modernEntry.name ||
    !cdragon.alias.startsWith("Jade_")
  ) {
    throw new Error(
      `Classic metadata mismatch for ${modernEntry.id}: expected id=${String(classicId)}, Jade_ alias, relatedPrimeItemId=${modernEntry.key}, name=${modernEntry.name}; received id=${String(cdragon.id)}, alias=${cdragon.alias}, relatedPrimeItemId=${String(cdragon.relatedPrimeItemId)}, name=${cdragon.name}`,
    );
  }
}

export function classicCatalogEntryFromCDragon(
  modernEntry: ChampionListData["data"][string],
  cdragon: CDragonChampion,
): ChampionListData["data"][string] {
  validateClassicMetadata(modernEntry, cdragon);
  return {
    id: cdragon.alias,
    key: String(cdragon.id),
    name: cdragon.name,
    modernKey: modernEntry.key,
  };
}

export function mergeClassicChampionEntries(
  normalChampionList: ChampionListData,
  previousChampionList: ChampionListData | undefined,
  discoveredEntries: readonly ChampionListData["data"][string][],
): ChampionListData {
  const normalByKey = new Map(
    Object.values(normalChampionList.data).map((entry) => [entry.key, entry]),
  );
  const data = { ...normalChampionList.data };
  if (previousChampionList !== undefined) {
    for (const [id, entry] of Object.entries(previousChampionList.data)) {
      if (id in data || !entry.id.startsWith("Jade_")) {
        continue;
      }
      const classicKey = Number(entry.key);
      if (!Number.isInteger(classicKey) || classicKey < 60_000) {
        throw new Error(
          `Historical Classic entry ${entry.id} has invalid Classic key ${entry.key}`,
        );
      }
      const modernKey = String(classicKey - 60_000);
      const modern = normalByKey.get(modernKey);
      if (modern === undefined) {
        throw new Error(
          `Historical Classic entry ${entry.id} has no normal champion counterpart`,
        );
      }
      data[id] = { ...entry, modernKey: modern.key };
    }
  }
  for (const entry of discoveredEntries) {
    data[entry.id] = entry;
  }
  return ChampionListSchema.parse({ data });
}

async function discoverClassicChampions(
  cdVersion: string,
  normalChampionList: ChampionListData,
  previousClassicIds: ReadonlySet<string>,
): Promise<ClassicDiscovery[]> {
  const candidates = Object.values(normalChampionList.data);
  const discoveries: ClassicDiscovery[] = [];
  for (let index = 0; index < candidates.length; index += 10) {
    const batch = candidates.slice(index, index + 10);
    const results = await Promise.all(
      batch.map(async (modernEntry): Promise<ClassicDiscovery | undefined> => {
        const modernId = Number(modernEntry.key);
        const classicId = 60_000 + modernId;
        const response = await fetchWithRetry(
          getCDragonChampionJsonUrl(cdVersion, classicId),
        );
        if (response.status === 404) {
          return;
        }
        if (!response.ok) {
          throw new Error(
            `Classic probe for ${modernEntry.id} failed: HTTP ${String(response.status)} ${response.statusText}`,
          );
        }
        const data: unknown = await response.json();
        const cdragon = CDragonChampionSchema.parse(data);
        validateClassicMetadata(modernEntry, cdragon);
        return {
          entry: classicCatalogEntryFromCDragon(modernEntry, cdragon),
          cdragon,
          isNew: !previousClassicIds.has(cdragon.alias),
        };
      }),
    );
    discoveries.push(...results.filter((result) => result !== undefined));
  }
  return discoveries;
}

export async function fetchChampionList(
  version: string,
  cdVersion: string,
): Promise<{
  championList: ChampionListData;
  discoveries: ClassicDiscovery[];
}> {
  console.log("\nFetching champion list...");
  const championListUrl = `${BASE_URL}/cdn/${version}/data/en_US/champion.json`;
  const championListResponse = await fetchWithRetry(championListUrl);
  const data: unknown = await championListResponse.json();
  const normalChampionList = ChampionListSchema.parse(data);
  const previousChampionListData = await (async () => {
    const previousChampionListFile = Bun.file(`${ASSETS_DIR}/champion.json`);
    if (!(await previousChampionListFile.exists())) {
      return;
    }
    const previousData: unknown = await previousChampionListFile.json();
    return ChampionListSchema.parse(previousData);
  })();
  const previousClassicIds = new Set(
    previousChampionListData === undefined
      ? []
      : Object.values(previousChampionListData.data)
          .filter((entry) => entry.id.startsWith("Jade_"))
          .map((entry) => entry.id),
  );
  const discoveries = await discoverClassicChampions(
    cdVersion,
    normalChampionList,
    previousClassicIds,
  );
  const championListData = mergeClassicChampionEntries(
    normalChampionList,
    previousChampionListData,
    discoveries.map((discovery) => discovery.entry),
  );

  const championNames = Object.keys(championListData.data);
  console.log(`Found ${String(championNames.length)} champions`);

  await Bun.write(
    `${ASSETS_DIR}/champion.json`,
    JSON.stringify(championListData, null, 2),
  );
  console.log("✓ Written champion.json");

  return { championList: championListData, discoveries };
}

async function downloadSingleClassicChampion(
  version: string,
  cdVersion: string,
  modern: ChampionListData["data"][string],
  discovery: ClassicDiscovery,
): Promise<void> {
  const { entry, cdragon } = discovery;
  const portraitPath = `${IMG_DIR}/champion/${entry.id}.png`;
  await downloadImage(
    `https://cdn.communitydragon.org/${version}/champion/${entry.key}/square`,
    portraitPath,
  );
  assertFileSizeAtMost(
    portraitPath,
    MAX_LOADING_SCREEN_IMAGE_BYTES,
    `${entry.id} portrait`,
  );

  const baseSkin = cdragon.skins.find(
    (skin) => skin.id === Number(entry.key) * 1000,
  );
  if (
    baseSkin?.loadScreenPath === null ||
    baseSkin?.loadScreenPath === undefined
  ) {
    throw new Error(
      `Classic champion ${entry.id} has no base loading asset metadata`,
    );
  }
  const loadingPath = `${IMG_DIR}/champion-loading/${entry.id}_0.jpg`;
  await downloadImage(
    resolveCDragonAssetUrl(cdVersion, baseSkin.loadScreenPath),
    loadingPath,
  );
  assertFileSizeAtMost(
    loadingPath,
    MAX_LOADING_SCREEN_IMAGE_BYTES,
    `${entry.id} loading art`,
  );

  const splashPath = `${IMG_DIR}/champion-splash/${entry.id}_0.jpg`;
  await downloadImage(
    getCDragonCenteredSplashUrl(version, Number(entry.key), 0),
    splashPath,
  );
  assertFileSizeAtMost(
    splashPath,
    MAX_SPLASH_IMAGE_BYTES,
    `${entry.id} splash art`,
  );

  const response = await fetchWithRetry(
    `${BASE_URL}/cdn/${version}/data/en_US/champion/${modern.id}.json`,
  );
  if (!response.ok) {
    throw new Error(
      `Failed to fetch modern data for new Classic champion ${entry.id}: HTTP ${String(response.status)}`,
    );
  }
  const modernData: unknown = await response.json();
  const wrapper = z
    .object({ data: z.record(z.string(), z.unknown()) })
    .parse(modernData);
  const modernChampion = wrapper.data[modern.id];
  if (modernChampion === undefined) {
    throw new Error(
      `Modern catalog data for ${modern.id} is missing its champion record`,
    );
  }
  await Bun.write(
    `${ASSETS_DIR}/champion/${entry.id}.json`,
    JSON.stringify({ data: { [entry.id]: modernChampion } }, null, 2),
  );
}

export async function downloadClassicChampionAssets(
  version: string,
  cdVersion: string,
  championList: ChampionListData,
  discoveries: ClassicDiscovery[],
): Promise<number> {
  if (discoveries.length === 0) {
    return 0;
  }
  console.log("\nDownloading League Classic champion assets...");
  const normalByKey = new Map(
    Object.values(championList.data)
      .filter((entry) => !entry.id.startsWith("Jade_"))
      .map((entry) => [entry.key, entry]),
  );
  let dataCount = 0;
  for (const discovery of discoveries) {
    const { entry } = discovery;
    const modern = normalByKey.get(entry.modernKey ?? "");
    if (modern === undefined) {
      throw new Error(
        `Classic champion ${entry.id} has no catalog data for modernKey ${entry.modernKey ?? "missing"}`,
      );
    }
    await downloadSingleClassicChampion(version, cdVersion, modern, discovery);
    dataCount++;
  }
  console.log(
    `✓ Downloaded ${String(discoveries.length)} Classic champion asset sets`,
  );
  console.log(`✓ Generated ${String(dataCount)} Classic champion data files`);
  return discoveries.length;
}
