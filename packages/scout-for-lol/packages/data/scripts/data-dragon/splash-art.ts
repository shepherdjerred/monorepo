import {
  IMG_DIR,
  BASE_URL,
  MAX_SPLASH_IMAGE_BYTES,
} from "#scripts/update-data-dragon-paths.ts";
import type { ChampionListData } from "#scripts/update-data-dragon-schemas.ts";
import {
  assertFileSizeAtMost,
  fetchWithRetry,
  getCDragonCenteredSplashUrl,
  numericChampionId,
} from "./http.ts";

type SplashSource = "cdragon" | "ddragon";

type SplashDownloadResult =
  | { status: "success"; source: SplashSource }
  | { status: "failed" };

type SplashFailure = {
  championName: string;
  championId: number;
  skinNum: number;
};

/**
 * Download a single champion splash-art image (base skin 0 in practice).
 *
 * Two-tier source resolution, mirroring `downloadLoadingScreenSkin` but with a
 * higher-resolution source order:
 *   1. CommunityDragon *centered* splash (≈1280×720), keyed by numeric champion
 *      id — the primary source because centered art stays framed when the ranked
 *      designs crop the wide splash.
 *   2. Data Dragon splash (≈1215×717), keyed by champion name.
 *
 * Both are ~4× the linear resolution of the loading-screen art the ranked
 * designs used before. Returns the source used so the caller can summarise
 * coverage; `failed` only when both sources fail.
 */
async function downloadSplashSkin(
  dataDragonVersion: string,
  championName: string,
  championId: number,
  skinNum: number,
): Promise<SplashDownloadResult> {
  const outputPath = `${IMG_DIR}/champion-splash/${championName}_${String(skinNum)}.jpg`;

  // Tier 1: CommunityDragon centered splash (by numeric champion id)
  const cdragonUrl = getCDragonCenteredSplashUrl(
    dataDragonVersion,
    championId,
    skinNum,
  );
  try {
    const response = await fetchWithRetry(cdragonUrl);
    if (response.ok) {
      const buffer = await response.arrayBuffer();
      await Bun.write(outputPath, buffer);
      assertFileSizeAtMost(
        outputPath,
        MAX_SPLASH_IMAGE_BYTES,
        `CommunityDragon centered splash ${championName}_${String(skinNum)}`,
      );
      return { status: "success", source: "cdragon" };
    }
  } catch {
    // Network error — fall through to Data Dragon
  }

  // Tier 2: Data Dragon splash (by champion name)
  const ddragonUrl = `${BASE_URL}/cdn/img/champion/splash/${championName}_${String(skinNum)}.jpg`;
  try {
    const response = await fetchWithRetry(ddragonUrl);
    if (!response.ok) {
      return { status: "failed" };
    }
    const buffer = await response.arrayBuffer();
    await Bun.write(outputPath, buffer);
    assertFileSizeAtMost(
      outputPath,
      MAX_SPLASH_IMAGE_BYTES,
      `Data Dragon splash ${championName}_${String(skinNum)}`,
    );
    return { status: "success", source: "ddragon" };
  } catch {
    return { status: "failed" };
  }
}

/**
 * Re-attempt splashes that failed BOTH sources on the first pass — same
 * fresh-patch CDN propagation-lag guard as `retryFailedLoadingScreens`.
 */
async function retryFailedSplashes(
  dataDragonVersion: string,
  failures: SplashFailure[],
  onSuccess: (failure: SplashFailure, source: SplashSource) => void,
): Promise<SplashFailure[]> {
  const ROUNDS = 3;
  const DELAY_MS = 30_000;
  let pending = failures;
  for (let round = 1; round <= ROUNDS && pending.length > 0; round++) {
    console.warn(
      `\n⏳ ${String(pending.length)} splash(es) missing from both sources — retry ${String(round)}/${String(ROUNDS)} after ${String(DELAY_MS / 1000)}s (likely fresh-patch CDN propagation lag)...`,
    );
    await Bun.sleep(DELAY_MS);
    const stillFailing: SplashFailure[] = [];
    for (const failure of pending) {
      const result = await downloadSplashSkin(
        dataDragonVersion,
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

function logAndAssertSplashSummary(
  cdragonCount: number,
  ddragonCount: number,
  ddragonByChampion: Record<string, number[]>,
  stillMissing: readonly SplashFailure[],
): void {
  console.log("");
  console.log("Splash art by source:");
  console.log(
    `  cdragon: ${cdragonCount.toString().padStart(5)} skins  (centered)`,
  );
  console.log(
    `  ddragon: ${ddragonCount.toString().padStart(5)} skins  (CommunityDragon centered missing — used Data Dragon)`,
  );
  console.log(`  failed:  ${stillMissing.length.toString().padStart(5)} skins`);

  if (Object.keys(ddragonByChampion).length > 0) {
    console.log("");
    console.log(
      "Data Dragon-sourced splashes (CommunityDragon centered missing):",
    );
    for (const [champion, skinNums] of Object.entries(ddragonByChampion)) {
      console.log(`  ${champion}: skins [${skinNums.join(",")}]`);
    }
  }

  if (stillMissing.length > 0) {
    console.error("");
    console.error(
      "❌ Splashes that failed BOTH sources (will not be on disk):",
    );
    for (const failure of stillMissing) {
      console.error(
        `  ${failure.championName}: skin ${String(failure.skinNum)}`,
      );
    }
    throw new Error(
      `update-data-dragon: ${stillMissing.length.toString()} splash(es) failed both CommunityDragon and Data Dragon`,
    );
  }
}

/**
 * Download high-resolution champion splash art — **base skin 0 only**.
 *
 * The ranked-banner / ranked-square report designs render one full-bleed splash
 * (the hero champion, always skin 0), so only base-skin art is needed. Non-zero
 * skins fall back to `_0` at runtime (`getChampionSplashImageBase64`), and
 * skin-aware ranked art would only need this loop to iterate more skins.
 *
 * Hard-fails (non-zero exit) if any champion's splash is missing from both
 * sources after the propagation-lag retries — silent data drift is exactly what
 * caused the original loading-screen "no picture" bug.
 */
export async function downloadChampionSplashImages(
  dataDragonVersion: string,
  championList: ChampionListData,
): Promise<{ imageCount: number }> {
  console.log("\nDownloading champion splash-art images (base skin 0)...");

  const championEntries = Object.entries(championList.data);
  let cdragonCount = 0;
  let ddragonCount = 0;
  const ddragonByChampion: Record<string, number[]> = {};
  const failedSkins: SplashFailure[] = [];

  const recordSuccess = (
    championName: string,
    skinNum: number,
    source: SplashSource,
  ): void => {
    if (source === "cdragon") {
      cdragonCount++;
    } else {
      ddragonCount++;
      (ddragonByChampion[championName] ??= []).push(skinNum);
    }
  };

  for (const [championName, listEntry] of championEntries) {
    const championId = numericChampionId(championName, listEntry.key);
    const result = await downloadSplashSkin(
      dataDragonVersion,
      championName,
      championId,
      0,
    );
    if (result.status === "success") {
      recordSuccess(championName, 0, result.source);
    } else {
      failedSkins.push({ championName, championId, skinNum: 0 });
    }
  }

  const stillMissing = await retryFailedSplashes(
    dataDragonVersion,
    failedSkins,
    (failure, source) => {
      recordSuccess(failure.championName, failure.skinNum, source);
    },
  );

  logAndAssertSplashSummary(
    cdragonCount,
    ddragonCount,
    ddragonByChampion,
    stillMissing,
  );

  const imageCount = cdragonCount + ddragonCount;
  console.log(
    `✓ Downloaded ${imageCount.toString()} champion splash images across ${championEntries.length.toString()} champions`,
  );
  return { imageCount };
}
