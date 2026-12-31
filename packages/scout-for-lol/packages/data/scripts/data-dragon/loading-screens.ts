import {
  IMG_DIR,
  BASE_URL,
  MAX_LOADING_SCREEN_IMAGE_BYTES,
} from "#scripts/update-data-dragon-paths.ts";
import type { ChampionListData } from "#scripts/update-data-dragon-schemas.ts";
import {
  assertFileSizeAtMost,
  clearCDragonChampionCacheEntry,
  fetchCDragonChampion,
  fetchWithRetry,
  numericChampionId,
  resolveCDragonAssetUrl,
} from "./http.ts";

type LoadingScreenSource = "ddragon" | "cdragon";

type LoadingScreenDownloadResult =
  | { status: "success"; source: LoadingScreenSource }
  | { status: "failed" };

type LoadingScreenFailure = {
  championName: string;
  championId: number;
  skinNum: number;
};

/**
 * Download a single loading-screen image.
 *
 * Tries Riot's Data Dragon CDN first (canonical URL pattern). On any non-200
 * response (notably 403 for newer "tier" skins like Praetorian / Star Nemesis
 * / Blood Moon / Flora Fatalis, which Riot does not host on Data Dragon),
 * falls back to CommunityDragon's mirror — looked up via that champion's
 * `loadScreenPath` from `cdragon/v1/champions/{championId}.json`.
 *
 * Returns the source used so the caller can summarise + meter coverage.
 * Returns `failed` only when both sources fail; that's a real bug worth a
 * loud warning + non-zero exit.
 */
async function downloadLoadingScreenSkin(
  cdVersion: string,
  championName: string,
  championId: number,
  skinNum: number,
): Promise<LoadingScreenDownloadResult> {
  const outputPath = `${IMG_DIR}/champion-loading/${championName}_${String(skinNum)}.jpg`;

  // Tier 1: Data Dragon
  const ddragonUrl = `${BASE_URL}/cdn/img/champion/loading/${championName}_${String(skinNum)}.jpg`;
  try {
    const response = await fetchWithRetry(ddragonUrl);
    if (response.ok) {
      const buffer = await response.arrayBuffer();
      await Bun.write(outputPath, buffer);
      assertFileSizeAtMost(
        outputPath,
        MAX_LOADING_SCREEN_IMAGE_BYTES,
        `Data Dragon loading screen ${championName}_${String(skinNum)}`,
      );
      return { status: "success", source: "ddragon" };
    }
  } catch {
    // Network error — fall through to CDragon
  }

  // Tier 2: CommunityDragon (resolve loadScreenPath for this skin)
  const cdragonChampion = await fetchCDragonChampion(cdVersion, championId);
  if (cdragonChampion === undefined) {
    return { status: "failed" };
  }
  // CommunityDragon `skin.id` follows championId * 1000 + skinNum (e.g. 9027
  // for Fiddlesticks Skin27, since Fiddlesticks championId = 9). Use that to
  // pick the right entry — it's more robust than fuzzy-matching skin names.
  const cdragonSkinId = championId * 1000 + skinNum;
  const skinEntry = cdragonChampion.skins.find((s) => s.id === cdragonSkinId);
  if (skinEntry?.loadScreenPath == null) {
    return { status: "failed" };
  }
  const cdragonUrl = resolveCDragonAssetUrl(
    cdVersion,
    skinEntry.loadScreenPath,
  );
  try {
    const response = await fetchWithRetry(cdragonUrl);
    if (!response.ok) {
      return { status: "failed" };
    }
    const buffer = await response.arrayBuffer();
    await Bun.write(outputPath, buffer);
    assertFileSizeAtMost(
      outputPath,
      MAX_LOADING_SCREEN_IMAGE_BYTES,
      `CommunityDragon loading screen ${championName}_${String(skinNum)}`,
    );
    return { status: "success", source: "cdragon" };
  } catch {
    return { status: "failed" };
  }
}

/**
 * Re-attempt loading screens that failed BOTH sources on the first pass.
 *
 * A freshly-released patch frequently has a handful of new skins missing from
 * the Data Dragon CDN *and* CommunityDragon for a few minutes after release;
 * the first pass loses that race and would otherwise hard-fail the entire
 * refresh (exactly what failed the 2026-06-20 weekly run on patch 16.12.1 —
 * Renata 31 / Zed 69 were on both CDNs hours later). Each round drops the
 * cached CDragon champion JSON so Tier 2 re-resolves, waits out propagation,
 * then retries only the still-missing skins. Genuinely-missing assets still
 * fail after every round, preserving the loud hard-fail downstream.
 */
async function retryFailedLoadingScreens(
  cdVersion: string,
  failures: LoadingScreenFailure[],
  onSuccess: (
    failure: LoadingScreenFailure,
    source: LoadingScreenSource,
  ) => void,
): Promise<LoadingScreenFailure[]> {
  const ROUNDS = 3;
  const DELAY_MS = 30_000;
  let pending = failures;
  for (let round = 1; round <= ROUNDS && pending.length > 0; round++) {
    console.warn(
      `\n⏳ ${String(pending.length)} loading screen(s) missing from both sources — retry ${String(round)}/${String(ROUNDS)} after ${String(DELAY_MS / 1000)}s (likely fresh-patch CDN propagation lag)...`,
    );
    await Bun.sleep(DELAY_MS);
    // Force Tier 2 to re-resolve: the champion JSON itself may have been absent.
    for (const failure of pending) {
      clearCDragonChampionCacheEntry(cdVersion, failure.championId);
    }
    const stillFailing: LoadingScreenFailure[] = [];
    for (const failure of pending) {
      const result = await downloadLoadingScreenSkin(
        cdVersion,
        failure.championName,
        failure.championId,
        failure.skinNum,
      );
      if (result.status === "success") {
        onSuccess(failure, result.source);
      } else {
        stillFailing.push(failure);
      }
    }
    pending = stillFailing;
  }
  return pending;
}

function logAndAssertLoadingScreenSummary(
  ddragonCount: number,
  cdragonCount: number,
  cdragonChampions: readonly string[],
  stillMissing: readonly LoadingScreenFailure[],
): void {
  const failedCount = stillMissing.length;
  console.log("");
  console.log("Loading screens by source:");
  console.log(`  ddragon: ${ddragonCount.toString().padStart(5)} skins`);
  console.log(
    `  cdragon: ${cdragonCount.toString().padStart(5)} skins  (Data Dragon CDN didn't have these — used CommunityDragon)`,
  );
  console.log(`  failed:  ${failedCount.toString().padStart(5)} skins`);

  if (cdragonChampions.length > 0) {
    console.log("");
    console.log(
      "CommunityDragon-sourced loading screens (Data Dragon CDN missing):",
    );
    for (const champion of cdragonChampions) {
      console.log(`  ${champion}`);
    }
  }

  if (failedCount > 0) {
    console.error("");
    console.error(
      "❌ Loading screens that failed BOTH sources (will not be on disk):",
    );
    for (const failure of stillMissing) {
      console.error(`  ${failure.championName}`);
    }
    console.error(
      `\n❌ ${failedCount.toString()} loading screen(s) could not be downloaded from either Data Dragon or CommunityDragon. Investigate before deploying.`,
    );
    throw new Error(
      `update-data-dragon: ${failedCount.toString()} loading screen(s) failed both Data Dragon and CommunityDragon`,
    );
  }
}

/**
 * Download champion loading screen art — base skin (skin 0) only.
 *
 * Only skin 0 is ever rendered: every report path resolves to the base skin,
 * so we no longer download the ~1,900 non-zero skins (or emit a champion→skin
 * map). Two-tier source resolution per champion:
 *   1. Data Dragon (`ddragon.leagueoflegends.com/cdn/img/champion/loading/...`)
 *   2. CommunityDragon (mirrors Riot's internal `lol-game-data` assets)
 *
 * If both sources fail for a champion, a loud warning is printed and the
 * function exits non-zero so CI catches it — silent data drift is exactly
 * what caused the original "no picture" bug.
 */
export async function downloadChampionLoadingImages(
  cdVersion: string,
  championList: ChampionListData,
): Promise<{ imageCount: number }> {
  console.log("\nDownloading champion loading screen images (skin 0 only)...");

  const championEntries = Object.entries(championList.data);
  let ddragonCount = 0;
  let cdragonCount = 0;
  const cdragonChampions: string[] = [];
  const failedSkins: LoadingScreenFailure[] = [];

  const recordSuccess = (
    championName: string,
    source: LoadingScreenSource,
  ): void => {
    if (source === "ddragon") {
      ddragonCount++;
    } else {
      cdragonCount++;
      cdragonChampions.push(championName);
    }
  };

  for (const [championName, listEntry] of championEntries) {
    const championId = numericChampionId(championName, listEntry.key);
    const result = await downloadLoadingScreenSkin(
      cdVersion,
      championName,
      championId,
      0,
    );
    if (result.status === "success") {
      recordSuccess(championName, result.source);
    } else {
      failedSkins.push({ championName, championId, skinNum: 0 });
    }
  }

  const stillMissing = await retryFailedLoadingScreens(
    cdVersion,
    failedSkins,
    (failure, source) => {
      recordSuccess(failure.championName, source);
    },
  );

  logAndAssertLoadingScreenSummary(
    ddragonCount,
    cdragonCount,
    cdragonChampions,
    stillMissing,
  );

  const imageCount = ddragonCount + cdragonCount;
  console.log(
    `✓ Downloaded ${imageCount.toString()} champion loading images across ${championEntries.length.toString()} champions`,
  );
  return { imageCount };
}
