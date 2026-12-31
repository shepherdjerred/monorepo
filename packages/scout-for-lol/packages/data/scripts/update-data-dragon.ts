#!/usr/bin/env bun
import { $ } from "bun";
import {
  getCommunityDragonVersion,
  ASSETS_DIR,
  MONOREPO_ROOT,
} from "./update-data-dragon-paths.ts";
import { SummonerSchema } from "#src/data-dragon/summoner.ts";
import { RuneTreeSchema } from "#src/data-dragon/runes.ts";
import {
  ItemSchema,
  ChampionListSchema,
} from "./update-data-dragon-schemas.ts";
import { downloadAbilityIcons } from "./ability-icons.ts";
import { writePatchChanges } from "./generate-patch-changes.ts";
import { classifySplashFacing } from "./classify-splash-facing.ts";
import {
  createDirectories,
  downloadAsset,
  ensureDir,
  getCommunityDragonPositionsUrl,
  getCommunityDragonUrl,
  getLatestVersion,
  readPreviousVersion,
} from "./data-dragon/http.ts";
import {
  downloadClassicBackground,
  downloadClassicChampionAssets,
  fetchChampionList,
} from "./data-dragon/classic.ts";
import {
  downloadChampionData,
  downloadChampionImages,
  downloadHistoricalRuneAssets,
  downloadItemImages,
  downloadLaneImages,
  downloadRuneImages,
  downloadSummonerSpellImages,
  generateAbilityFacts,
  writeJsonAssets,
} from "./data-dragon/core-assets.ts";
import {
  downloadAugmentImages,
  fetchAndSaveArenaAugments,
  fetchAugmentNames,
  saveAugmentNames,
} from "./data-dragon/augments.ts";
import { downloadChampionLoadingImages } from "./data-dragon/loading-screens.ts";
import { downloadChampionSplashImages } from "./data-dragon/splash-art.ts";
import {
  maybeAppendChangelogEntry,
  updateSnapshots,
} from "./data-dragon/post-refresh.ts";

function assertPinnedVersion(
  option: string,
  requested: string | undefined,
  committed: string,
): void {
  if (requested !== undefined && requested !== committed) {
    throw new Error(
      `${option} must use the committed Data Dragon version ${committed}; received ${requested}`,
    );
  }
}

async function requireCommittedVersion(
  option: string,
  requested: string | undefined,
  missingMessage: string,
): Promise<string> {
  const previousVersion = await readPreviousVersion();
  if (previousVersion === undefined) {
    throw new Error(missingMessage);
  }
  assertPinnedVersion(option, requested, previousVersion);
  return previousVersion;
}

async function runClassicAssetsOnly(
  requestedVersion: string | undefined,
): Promise<void> {
  const version = await requireCommittedVersion(
    "--classic-assets-only",
    requestedVersion,
    "--classic-assets-only requires a Data Dragon version",
  );
  const cdVersion = getCommunityDragonVersion(version);
  await createDirectories();
  await downloadClassicBackground(cdVersion);
  const { championList, discoveries } = await fetchChampionList(
    version,
    cdVersion,
  );
  await downloadClassicChampionAssets(
    version,
    cdVersion,
    championList,
    discoveries,
  );
  await $`cd ${MONOREPO_ROOT} && bun run --cwd packages/scout-for-lol/packages/data generate:asset-manifest --write`;
  await classifySplashFacing();
}

async function runAbilityFactsOnly(
  requestedVersion: string | undefined,
): Promise<void> {
  const previousVersion = await requireCommittedVersion(
    "--ability-facts-only",
    requestedVersion,
    "--ability-facts-only requires a committed version.json",
  );
  const cdVersion = getCommunityDragonVersion(previousVersion);
  await ensureDir(`${ASSETS_DIR}/ability-facts`);
  const committedChampionList: unknown = await Bun.file(
    `${ASSETS_DIR}/champion.json`,
  ).json();
  const championNames = Object.values(
    ChampionListSchema.parse(committedChampionList).data,
  )
    .filter((entry) => !entry.id.startsWith("Jade_"))
    .map((entry) => entry.id);
  await generateAbilityFacts(cdVersion, championNames);
  await $`cd ${MONOREPO_ROOT} && bun run --cwd packages/scout-for-lol/packages/data generate:game-facts`;
}

async function runPartialMode(
  requestedVersion: string | undefined,
): Promise<boolean> {
  if (process.argv.includes("--augment-names-only")) {
    const previousVersion = await requireCommittedVersion(
      "--augment-names-only",
      requestedVersion,
      "--augment-names-only requires a committed version",
    );
    await saveAugmentNames(
      await fetchAugmentNames(getCommunityDragonVersion(previousVersion)),
    );
    return true;
  }
  if (process.argv.includes("--arena-augments-only")) {
    const previousVersion = await requireCommittedVersion(
      "--arena-augments-only",
      requestedVersion,
      "--arena-augments-only requires a committed version",
    );
    await fetchAndSaveArenaAugments(getCommunityDragonVersion(previousVersion));
    return true;
  }
  if (process.argv.includes("--classic-assets-only")) {
    await runClassicAssetsOnly(requestedVersion);
    return true;
  }
  // --ability-facts-only regenerates just assets/ability-facts/ from the
  // committed Data Dragon champion files + live CommunityDragon bins,
  // pinned to the committed version so facts and assets stay in lockstep.
  if (process.argv.includes("--ability-facts-only")) {
    await runAbilityFactsOnly(requestedVersion);
    return true;
  }
  // --snapshots-only skips version resolution + asset download and jumps
  // straight to the install-refresh + snapshot-test step, against
  // whatever Data Dragon assets are already committed in the tree. Used by
  // the temporal-schedule-rehearsal CI canary to exercise the exact step
  // that broke scout-data-dragon-weekly-refresh without a network fetch or
  // a real version bump.
  if (process.argv.includes("--snapshots-only")) {
    console.log("\n📸 Updating snapshots (--snapshots-only)...");
    await updateSnapshots();
    console.log("✅ Snapshots updated");
    return true;
  }
  return false;
}

type RefreshCounts = {
  spellImagesCount: number;
  itemImagesCount: number;
  championImagesCount: number;
  championDataCount: number;
  runeImagesCount: number;
  historicalRuneImagesCount: number;
  augmentImagesCount: number;
  laneImagesCount: number;
  loadingImagesCount: number;
  splashImagesCount: number;
  classicImagesCount: number;
};

function logRefreshSummary(version: string, counts: RefreshCounts): void {
  const totalImages =
    counts.spellImagesCount +
    counts.itemImagesCount +
    counts.championImagesCount +
    counts.runeImagesCount +
    counts.historicalRuneImagesCount +
    counts.augmentImagesCount +
    counts.laneImagesCount +
    counts.loadingImagesCount +
    counts.splashImagesCount +
    counts.classicImagesCount;
  console.log(
    `\n✅ Successfully updated Data Dragon assets to version ${version}`,
  );
  console.log(`\nAssets written to: ${ASSETS_DIR}`);
  console.log(`Total images downloaded: ${String(totalImages)}`);
  console.log(`  - ${String(counts.spellImagesCount)} summoner spell images`);
  console.log(`  - ${String(counts.itemImagesCount)} item images`);
  console.log(
    `  - ${String(counts.championImagesCount)} champion portrait images`,
  );
  console.log(
    `  - ${String(counts.loadingImagesCount)} champion loading screen images`,
  );
  console.log(
    `  - ${String(counts.splashImagesCount)} champion splash-art images (skin 0)`,
  );
  console.log(
    `  - ${String(counts.classicImagesCount)} League Classic champion asset sets`,
  );
  console.log(`  - ${String(counts.runeImagesCount)} rune images`);
  console.log(
    `  - ${String(counts.historicalRuneImagesCount)} historical rune images`,
  );
  console.log(`  - ${String(counts.augmentImagesCount)} augment images`);
  console.log(`  - ${String(counts.laneImagesCount)} lane position icons`);
  console.log(
    `  - ${String(counts.championDataCount)} champion data files (abilities/passives)`,
  );
}

async function runFullRefresh(
  requestedVersion: string | undefined,
): Promise<void> {
  const version = requestedVersion ?? (await getLatestVersion());
  // Capture the on-disk version BEFORE writeJsonAssets overwrites it so the
  // changelog step can detect a minor-version bump.
  const previousVersion = await readPreviousVersion();
  const cdVersion = getCommunityDragonVersion(version);
  const communityDragonUrl = getCommunityDragonUrl(cdVersion);
  const communityDragonPositionsUrl = getCommunityDragonPositionsUrl(cdVersion);
  console.log(
    `\nUsing Data Dragon version: ${version} (CommunityDragon: ${cdVersion})\n`,
  );

  await createDirectories();
  await downloadClassicBackground(cdVersion);

  const summoner = await downloadAsset(
    version,
    "summoner.json",
    SummonerSchema,
  );
  const items = await downloadAsset(version, "item.json", ItemSchema);
  const runes = await downloadAsset(
    version,
    "runesReforged.json",
    RuneTreeSchema,
  );

  await writeJsonAssets(summoner, items, runes, version);

  const { championList, discoveries } = await fetchChampionList(
    version,
    cdVersion,
  );
  const championNames = Object.values(championList.data)
    .filter((entry) => !entry.id.startsWith("Jade_"))
    .map((entry) => entry.id);

  const spellImagesCount = await downloadSummonerSpellImages(version, summoner);
  const itemImagesCount = await downloadItemImages(version, items);
  const championImagesCount = await downloadChampionImages(
    version,
    championNames,
  );
  const championDataCount = await downloadChampionData(version, championNames);
  // Must run after downloadChampionData: reads the freshly written
  // assets/champion/{Key}.json files.
  await downloadAbilityIcons(version);
  await generateAbilityFacts(cdVersion, championNames);
  const runeImagesCount = await downloadRuneImages(runes);
  const historicalRuneImagesCount = await downloadHistoricalRuneAssets();
  const augmentImagesCount = await downloadAugmentImages(
    communityDragonUrl,
    cdVersion,
  );
  const laneImagesCount = await downloadLaneImages(communityDragonPositionsUrl);

  const modernChampions = {
    data: Object.fromEntries(
      Object.entries(championList.data).filter(
        ([, entry]) => !entry.id.startsWith("Jade_"),
      ),
    ),
  };
  const { imageCount: loadingImagesCount } =
    await downloadChampionLoadingImages(cdVersion, modernChampions);
  const { imageCount: splashImagesCount } = await downloadChampionSplashImages(
    version,
    modernChampions,
  );
  const classicImagesCount = await downloadClassicChampionAssets(
    version,
    cdVersion,
    championList,
    discoveries,
  );
  await $`cd ${MONOREPO_ROOT} && bun run --cwd packages/scout-for-lol/packages/data generate:asset-manifest --write`;
  await $`cd ${MONOREPO_ROOT} && bun run --cwd packages/scout-for-lol/packages/data generate:game-facts`;
  // New or changed splashes get a facing entry; a model failure fails the
  // refresh rather than leaving the metadata stale.
  await classifySplashFacing();

  logRefreshSummary(version, {
    spellImagesCount,
    itemImagesCount,
    championImagesCount,
    championDataCount,
    runeImagesCount,
    historicalRuneImagesCount,
    augmentImagesCount,
    laneImagesCount,
    loadingImagesCount,
    splashImagesCount,
    classicImagesCount,
  });

  console.log("\n📸 Updating snapshots...");
  await updateSnapshots();
  console.log("✅ Snapshots updated");

  await maybeAppendChangelogEntry(previousVersion, version);

  console.log("\n📜 Regenerating patch changes from the archive...");
  await writePatchChanges();
}

async function main(): Promise<void> {
  try {
    const requestedVersion = process.argv.find((argument) =>
      /^\d+\.\d+\.\d+$/.test(argument),
    );
    if (await runPartialMode(requestedVersion)) {
      return;
    }
    await runFullRefresh(requestedVersion);
  } catch (error) {
    console.error("\n❌ Error updating Data Dragon assets:");
    console.error(error);
    process.exit(1);
  }
}

if (import.meta.main) {
  void main();
}
