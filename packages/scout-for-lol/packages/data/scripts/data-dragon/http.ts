import { z } from "zod";
import { first } from "remeda";
import { $ } from "bun";
import {
  ASSETS_DIR,
  IMG_DIR,
  BASE_URL,
  BYTES_PER_MIB,
} from "#scripts/update-data-dragon-paths.ts";
import {
  CDragonChampionSchema,
  type CDragonChampion,
} from "#scripts/update-data-dragon-schemas.ts";

/**
 * CommunityDragon *centered* splash art (≈1280×720) keyed by numeric champion
 * id. Centered composition keeps the champion framed when the ranked report
 * designs crop the wide splash to their banner / square canvases. Verified 200
 * for id 62 (Wukong) skin 0/1 on 2026-07-25.
 */
export function getCDragonCenteredSplashUrl(
  dataDragonVersion: string,
  championId: number,
  skinNum: number,
): string {
  return `https://cdn.communitydragon.org/${dataDragonVersion}/champion/${championId.toString()}/splash-art/centered/skin/${skinNum.toString()}`;
}

export function getCommunityDragonUrl(cdVersion: string): string {
  return `https://raw.communitydragon.org/${cdVersion}/game`;
}

export function getCommunityDragonPositionsUrl(cdVersion: string): string {
  return `https://raw.communitydragon.org/${cdVersion}/plugins/rcp-fe-lol-clash/global/default/assets/images/position-selector/positions`;
}

export function getArenaAugmentsUrl(cdVersion: string): string {
  return `https://raw.communitydragon.org/${cdVersion}/cdragon/arena/en_us.json`;
}

function getCDragonLolGameDataBase(cdVersion: string): string {
  return `https://raw.communitydragon.org/${cdVersion}/plugins/rcp-be-lol-game-data/global/default`;
}

export function getCDragonAugmentNamesUrl(cdVersion: string): string {
  return `${getCDragonLolGameDataBase(cdVersion)}/v1/cherry-augments.json`;
}

export function getCDragonChampionJsonUrl(
  cdVersion: string,
  championId: number,
): string {
  return `${getCDragonLolGameDataBase(cdVersion)}/v1/champions/${championId.toString()}.json`;
}

/**
 * CommunityDragon per-champion game bin (converted `.bin` → JSON), keyed by
 * the champion's internal alias — identical to the Data Dragon id/key (e.g.
 * "MonkeyKing"), lowercased. Carries `mSpell.DataValues` and
 * `mSpellCalculations`, the only public source for ability damage numbers
 * (Data Dragon tooltips leave them as unresolved templates). Verified 200 for
 * chogath/pyke/karthus on 16.16 on 2026-09-05.
 */
export function getCDragonChampionBinUrl(
  cdVersion: string,
  championAlias: string,
): string {
  const lowered = championAlias.toLowerCase();
  return `https://raw.communitydragon.org/${cdVersion}/game/data/characters/${lowered}/${lowered}.bin.json`;
}

/**
 * Resolve a CommunityDragon `lol-game-data` asset URL.
 *
 * `loadScreenPath` values look like
 *   `/lol-game-data/assets/ASSETS/Characters/Fiddlesticks/Skins/Skin27/FiddleSticksLoadscreen_27.jpg`
 *
 * To fetch them: lowercase, strip the leading `/lol-game-data/assets`, then
 * prepend the rcp-be-lol-game-data plugin path. Verified against the live
 * CDN (e.g. Fiddlesticks_27 = HTTP 200, ~49 KB) on 2026-04-25.
 */
export function resolveCDragonAssetUrl(
  cdVersion: string,
  loadScreenPath: string,
): string {
  const lowered = loadScreenPath.toLowerCase();
  const stripped = lowered.startsWith("/lol-game-data/assets")
    ? lowered.slice("/lol-game-data/assets".length)
    : lowered;
  return `${getCDragonLolGameDataBase(cdVersion)}${stripped}`;
}

/**
 * `fetch` with bounded retries for transient failures (network errors and 5xx).
 * Data Dragon / CommunityDragon occasionally blip during a fresh patch release;
 * a single attempt turns that into a hard failure. 4xx responses are returned
 * as-is (not retried) — callers decide what a 404 means (e.g. the two-tier
 * loading-screen fallback, or the propagation-lag retry pass below), and fast
 * retries don't help a "not yet published" asset anyway.
 */
export async function fetchWithRetry(
  url: string,
  init?: RequestInit,
  options: { attempts?: number; baseDelayMs?: number } = {},
): Promise<Response> {
  const attempts = options.attempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 1000;
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, init);
      if (response.status < 500) {
        return response;
      }
      lastError = new Error(`HTTP ${String(response.status)} from ${url}`);
      // Discard the 5xx body so the TCP connection returns to the pool
      // immediately instead of waiting on GC — matters across the many
      // requests this script makes when several 5xx land in a retry window.
      void response.body?.cancel();
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) {
      await Bun.sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(`fetch failed for ${url}: ${String(lastError)}`);
}

const cdragonChampionCache = new Map<string, CDragonChampion | undefined>();

export function clearCDragonChampionCacheEntry(
  cdVersion: string,
  championId: number,
): void {
  cdragonChampionCache.delete(`${cdVersion}:${championId.toString()}`);
}

/**
 * Fetch (and cache) the CommunityDragon per-champion JSON. Returns `undefined`
 * if the lookup fails — callers must treat that as "no fallback available".
 */
export async function fetchCDragonChampion(
  cdVersion: string,
  championId: number,
): Promise<CDragonChampion | undefined> {
  const cacheKey = `${cdVersion}:${championId.toString()}`;
  if (cdragonChampionCache.has(cacheKey)) {
    return cdragonChampionCache.get(cacheKey);
  }
  try {
    const response = await fetchWithRetry(
      getCDragonChampionJsonUrl(cdVersion, championId),
    );
    if (!response.ok) {
      // Definitive miss (e.g. 404) — safe to cache so we don't re-request it.
      cdragonChampionCache.set(cacheKey, undefined);
      return;
    }
    const data: unknown = await response.json();
    const parsed = CDragonChampionSchema.parse(data);
    cdragonChampionCache.set(cacheKey, parsed);
    return parsed;
  } catch {
    // Transient (network error after retries, or a parse blip during fresh-patch
    // propagation). Do NOT cache `undefined` — caching it here would blank the
    // CommunityDragon fallback for EVERY skin of this champion for the whole run.
    // Leaving it uncached lets the loading-screen propagation-lag retry re-fetch.
    return;
  }
}

export async function ensureDir(path: string): Promise<void> {
  await $`mkdir -p ${path}`;
}

export async function createDirectories(): Promise<void> {
  await ensureDir(ASSETS_DIR);
  await ensureDir(`${IMG_DIR}/champion`);
  await ensureDir(`${IMG_DIR}/item`);
  await ensureDir(`${IMG_DIR}/spell`);
  await ensureDir(`${IMG_DIR}/rune`);
  await ensureDir(`${IMG_DIR}/augment`);
  await ensureDir(`${IMG_DIR}/lane`);
  await ensureDir(`${IMG_DIR}/champion-loading`);
  await ensureDir(`${IMG_DIR}/champion-splash`);
  await ensureDir(`${IMG_DIR}/background`);
  await ensureDir(`${ASSETS_DIR}/champion`);
  await ensureDir(`${ASSETS_DIR}/ability-facts`);
}

export async function getLatestVersion(): Promise<string> {
  console.log("Fetching latest version...");
  const response = await fetchWithRetry(`${BASE_URL}/api/versions.json`);
  const data: unknown = await response.json();
  const versions = z.array(z.string()).parse(data);
  const latestVersion = first(versions);
  if (latestVersion === undefined) {
    throw new Error("No versions available");
  }
  return latestVersion;
}

export async function downloadAsset<T>(
  version: string,
  filename: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const url = `${BASE_URL}/cdn/${version}/data/en_US/${filename}`;
  console.log(`Downloading ${filename} from ${url}...`);

  const response = await fetchWithRetry(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${filename}: ${String(response.status)} ${response.statusText}`,
    );
  }

  const data: unknown = await response.json();

  console.log(`Validating ${filename}...`);
  return schema.parse(data);
}

export async function downloadImage(
  url: string,
  outputPath: string,
): Promise<void> {
  const response = await fetchWithRetry(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch image ${url}: ${String(response.status)}`);
  }
  const buffer = await response.arrayBuffer();
  await Bun.write(outputPath, buffer);
}

function formatMib(bytes: number): string {
  return `${(bytes / BYTES_PER_MIB).toFixed(2)} MiB`;
}

export function assertFileSizeAtMost(
  path: string,
  maxBytes: number,
  description: string,
): void {
  const size = Bun.file(path).size;
  if (size > maxBytes) {
    throw new Error(
      `${description} is ${formatMib(size)}, which exceeds ${formatMib(maxBytes)}: ${path}`,
    );
  }
}

export async function downloadImagesInBatches(
  items: { url: string; path: string; name: string }[],
  batchSize = 10,
): Promise<void> {
  let completed = 0;
  const total = items.length;

  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (item) => {
        try {
          await downloadImage(item.url, item.path);
          completed++;
          if (completed === total || completed % 20 === 0) {
            console.log(
              `  Downloaded ${String(completed)}/${String(total)} images...`,
            );
          }
        } catch (error) {
          console.warn(`  ⚠ Failed to download ${item.name}: ${String(error)}`);
        }
      }),
    );
  }
}

export function numericChampionId(name: string, key: string): number {
  const championId = Number(key);
  if (!Number.isSafeInteger(championId) || championId <= 0) {
    throw new Error(`Champion ${name} has invalid championId ${key}`);
  }
  return championId;
}

const VersionFileSchema = z.object({ version: z.string().min(1) });

/**
 * Read the version currently committed on disk, before this run overwrites it.
 * Returns undefined on a first-ever run or an unparseable file so the changelog
 * step simply no-ops rather than guessing.
 */
export async function readPreviousVersion(): Promise<string | undefined> {
  const file = Bun.file(`${ASSETS_DIR}/version.json`);
  if (!(await file.exists())) {
    return;
  }
  const data: unknown = await file.json();
  const parsed = VersionFileSchema.safeParse(data);
  return parsed.success ? parsed.data.version : undefined;
}
