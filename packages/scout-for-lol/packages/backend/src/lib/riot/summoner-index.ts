/**
 * Self-maintaining cache of known summoners (the `SummonerIndex` table).
 *
 * Powers fast prefix autocomplete in the web "add player" flow. It is
 * populated by `recordRiotResolution` on every confirmed Riot lookup (and a
 * one-off `backfillFromExisting`), and self-heals: a Riot ID that no longer
 * resolves is evicted. Riot IDs are public, so the index is global; the
 * *search* procedure that reads it is still guild-admin gated.
 */

import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { LeaguePuuidSchema, RegionSchema } from "@scout-for-lol/data";
import type { Prisma } from "#generated/prisma/client/index.js";
import { prisma } from "#src/database/index.ts";
import { unscopedPrisma } from "#src/database/tenancy/unscoped.ts";
import { fetchDistinctPrematchIdentities } from "#src/reports/duckdb/prematch-lake-reads.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("summoner-index");

export type SummonerSuggestion = {
  puuid: LeaguePuuid;
  gameName: string;
  tagLine: string;
  region: string;
};

/** Split `gameName#tagLine` on the last `#` (game names can't contain `#`). */
export function parseRiotId(
  riotId: string,
): { gameName: string; tagLine: string } | null {
  const hash = riotId.lastIndexOf("#");
  return hash <= 0 || hash === riotId.length - 1
    ? null
    : { gameName: riotId.slice(0, hash), tagLine: riotId.slice(hash + 1) };
}

/**
 * Prefix search over `gameName`. Case-insensitive by contract: SQLite's LIKE
 * was ASCII-case-insensitive for free; Postgres LIKE is not, so `mode:
 * "insensitive"` (ILIKE) keeps autocomplete matching differently-cased Riot
 * IDs. ILIKE cannot use the plain b-tree index — acceptable at this table's
 * size (thousands of rows, loopback query).
 */
export async function searchIndex(
  query: string,
  limit: number,
): Promise<SummonerSuggestion[]> {
  const trimmed = query.trim();
  if (trimmed.length === 0) return [];
  const rows = await prisma.summonerIndex.findMany({
    where: { gameName: { startsWith: trimmed, mode: "insensitive" } },
    orderBy: [{ gameName: "asc" }, { id: "asc" }],
    take: limit,
  });
  return rows.map((row) => ({
    puuid: row.puuid,
    gameName: row.gameName,
    tagLine: row.tagLine,
    region: row.region,
  }));
}

export async function upsertSummoner(input: SummonerSuggestion): Promise<void> {
  // The Prisma client brands `puuid`/`region`; validate before writing and
  // skip rows whose stored region/puuid can't be parsed.
  const puuid = LeaguePuuidSchema.safeParse(input.puuid);
  const region = RegionSchema.safeParse(input.region);
  if (!puuid.success || !region.success) {
    logger.warn("Skipping summoner index upsert: invalid puuid/region", {
      region: input.region,
    });
    return;
  }
  const now = new Date();
  await prisma.summonerIndex.upsert({
    where: { puuid: puuid.data },
    create: {
      puuid: puuid.data,
      gameName: input.gameName,
      tagLine: input.tagLine,
      region: region.data,
      lastVerifiedAt: now,
      createdTime: now,
      updatedTime: now,
    },
    update: {
      gameName: input.gameName,
      tagLine: input.tagLine,
      region: region.data,
      lastVerifiedAt: now,
      updatedTime: now,
    },
  });
}

export async function evictByRiotId(input: {
  gameName: string;
  tagLine: string;
}): Promise<void> {
  await prisma.summonerIndex.deleteMany({
    where: { gameName: input.gameName, tagLine: input.tagLine },
  });
}

/**
 * Maintain the index after a Riot resolution: add on a confirmed hit, evict on
 * a confirmed miss. Fail-soft — a cache write must never break the resolution
 * it piggybacks on.
 */
export async function recordRiotResolution(params: {
  gameName: string;
  tagLine: string;
  region: string;
  puuid: LeaguePuuid | null;
}): Promise<void> {
  try {
    if (params.puuid === null) {
      await evictByRiotId({
        gameName: params.gameName,
        tagLine: params.tagLine,
      });
      return;
    }
    await upsertSummoner({
      puuid: params.puuid,
      gameName: params.gameName,
      tagLine: params.tagLine,
      region: params.region,
    });
  } catch (error) {
    logger.warn("Failed to update summoner index", { error });
  }
}

/** Rows inserted into the index per `createMany`. */
const BACKFILL_BATCH_SIZE = 500;

/**
 * Seed the index from data we already have: every resolved `Account` plus
 * every distinct tracked player observed in a spectator game (report-lake
 * prematch rows carry the real Riot ID from the spectator API).
 *
 * **Incremental + idempotent**: only PUUIDs not already indexed are inserted,
 * so it's cheap to re-run (it runs automatically on each backend startup).
 */
export async function backfillFromExisting(): Promise<{
  inserted: number;
  scanned: number;
}> {
  const indexed = await prisma.summonerIndex.findMany({
    select: { puuid: true },
  });
  const existing = new Set<string>(indexed.map((row) => row.puuid));

  const now = new Date();
  const toCreate = new Map<string, Prisma.SummonerIndexCreateManyInput>();
  const consider = (
    puuid: LeaguePuuid,
    gameName: string,
    tagLine: string,
    region: string,
  ) => {
    if (existing.has(puuid) || toCreate.has(puuid)) return;
    const parsedPuuid = LeaguePuuidSchema.safeParse(puuid);
    const parsedRegion = RegionSchema.safeParse(region);
    if (!parsedPuuid.success || !parsedRegion.success) return;
    toCreate.set(puuid, {
      puuid: parsedPuuid.data,
      gameName,
      tagLine,
      region: parsedRegion.data,
      lastVerifiedAt: now,
      createdTime: now,
      updatedTime: now,
    });
  };

  const accounts = await unscopedPrisma.account.findMany({
    where: { riotGameName: { not: null }, riotTagLine: { not: null } },
    select: {
      puuid: true,
      riotGameName: true,
      riotTagLine: true,
      region: true,
    },
  });
  for (const account of accounts) {
    if (account.riotGameName === null || account.riotTagLine === null) continue;
    consider(
      account.puuid,
      account.riotGameName,
      account.riotTagLine,
      account.region,
    );
  }

  // Distinct spectator identities come from the report lake (DuckDB does
  // the DISTINCT — a few thousand rows). Lake prematch rows are global and
  // carry no region, so join region through the tracked Account rows; this
  // also preserves the old tracked-only semantics (untracked participants
  // have no Account and are skipped). Fail-soft before the first compaction:
  // an empty lake yields no identities and the idempotent backfill simply
  // re-runs on the next startup.
  const regionByPuuid = new Map<string, string>();
  for (const account of await unscopedPrisma.account.findMany({
    select: { puuid: true, region: true },
  })) {
    regionByPuuid.set(account.puuid, account.region);
  }
  const identities = await fetchDistinctPrematchIdentities();
  let factsScanned = 0;
  for (const identity of identities) {
    factsScanned++;
    const region = regionByPuuid.get(identity.puuid);
    if (region === undefined) continue;
    const parsed = parseRiotId(identity.riot_id);
    if (parsed === null) continue;
    consider(
      LeaguePuuidSchema.parse(identity.puuid),
      parsed.gameName,
      parsed.tagLine,
      region,
    );
  }

  const rows = [...toCreate.values()];
  for (let i = 0; i < rows.length; i += BACKFILL_BATCH_SIZE) {
    await prisma.summonerIndex.createMany({
      data: rows.slice(i, i + BACKFILL_BATCH_SIZE),
    });
  }

  const scanned = accounts.length + factsScanned;
  logger.info("Summoner index backfill complete", {
    inserted: rows.length,
    scanned,
    alreadyIndexed: existing.size,
  });
  return { inserted: rows.length, scanned };
}
