/**
 * Cache, S3 reader, and pure aggregation helpers for the social graph engine.
 */

import {
  LeaguePuuidSchema,
  RawMatchSchema,
  RiotIdSchema,
  RiotMatchIdSchema,
  type LeaguePuuid,
  type RawMatch,
  type Region,
  type RiotMatchId,
} from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import { isUserLobby } from "#src/lib/teammates/suggest.ts";
import { loadS3BufferOrNull } from "#src/storage/s3-helpers.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("teammate-social-graph");

const S3_READ_CONCURRENCY = 8;
const PARTICIPANT_CACHE_TTL_MS = 30 * 60 * 1000;
const MAX_PARTICIPANT_CACHE_ENTRIES = 5000;
const MAX_TOP_N = 25;

export type SocialGraphSuggestionRow = {
  puuid: LeaguePuuid;
  gameName: string;
  tagLine: string;
  riotId: string;
  suggestedAlias: string;
  region: Region;
  gamesTogether: number;
  sharedWithCount: number;
  sharedWithAliases: string[];
  lastPlayedMs: number;
};

export type CachedMatchParticipant = {
  readonly puuid: LeaguePuuid | null;
  readonly teamId: number;
  readonly riotIdGameName: string | undefined;
  readonly riotIdTagline: string;
};

export type CachedMatchSummary = {
  readonly matchId: RiotMatchId;
  readonly isUserLobby: boolean;
  readonly gameEndTimestamp: number;
  readonly participants: readonly CachedMatchParticipant[];
};

export type ParticipantCache = {
  get: (matchId: RiotMatchId) => CachedMatchSummary | undefined;
  set: (summary: CachedMatchSummary) => void;
  clear: () => void;
  size: () => number;
};

/**
 * Bounded in-memory TTL cache of parsed match participant summaries (30m TTL).
 */
export function createParticipantCache(opts?: {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}): ParticipantCache {
  const ttlMs = opts?.ttlMs ?? PARTICIPANT_CACHE_TTL_MS;
  const maxEntries = opts?.maxEntries ?? MAX_PARTICIPANT_CACHE_ENTRIES;
  const now = opts?.now ?? Date.now;
  const entries = new Map<
    RiotMatchId,
    { expiresAt: number; value: CachedMatchSummary }
  >();

  return {
    get(matchId: RiotMatchId): CachedMatchSummary | undefined {
      const hit = entries.get(matchId);
      if (hit === undefined) return;
      if (hit.expiresAt <= now()) {
        entries.delete(matchId);
        return;
      }
      return hit.value;
    },
    set(summary: CachedMatchSummary): void {
      if (entries.has(summary.matchId)) {
        entries.delete(summary.matchId);
      } else if (entries.size >= maxEntries) {
        const oldestKey = entries.keys().next().value;
        if (oldestKey !== undefined) {
          entries.delete(oldestKey);
        }
      }
      entries.set(summary.matchId, {
        expiresAt: now() + ttlMs,
        value: summary,
      });
    },
    clear(): void {
      entries.clear();
    },
    size(): number {
      return entries.size;
    },
  };
}

export function summarizeRawMatch(
  match: RawMatch,
  matchId?: RiotMatchId,
): CachedMatchSummary {
  return {
    matchId: matchId ?? match.metadata.matchId,
    isUserLobby: isUserLobby(match),
    gameEndTimestamp: match.info.gameEndTimestamp,
    participants: match.info.participants.map((participant) => {
      const parsedPuuid =
        participant.puuid === null
          ? null
          : (LeaguePuuidSchema.safeParse(participant.puuid).data ?? null);
      return {
        puuid: parsedPuuid,
        teamId: participant.teamId,
        riotIdGameName: participant.riotIdGameName,
        riotIdTagline: participant.riotIdTagline,
      };
    }),
  };
}

export type ScannedMatchRound = {
  readonly summary: CachedMatchSummary;
  readonly region: Region;
};

type CandidateTally = {
  gameName: string;
  tagLine: string;
  region: Region;
  gamesTogether: number;
  pairGames: number;
  sharedSeedPuuids: Set<LeaguePuuid>;
  lastPlayedMs: number;
  lastMatchId: RiotMatchId;
};

function compareStrings(left: string, right: string): number {
  if (left < right) return -1;
  return left > right ? 1 : 0;
}

/**
 * Ranking score balancing mutual-friend breadth with shared-game depth.
 */
function candidateRankScore(row: {
  gamesTogether: number;
  pairGames: number;
  sharedWithCount: number;
}): number {
  const mutualBonus =
    row.gamesTogether >= 2
      ? (row.sharedWithCount - 1) * 4
      : row.sharedWithCount - 1;
  return row.gamesTogether * 2 + row.pairGames + mutualBonus;
}

function suggestibleParticipantPuuid(
  participant: CachedMatchParticipant,
  seedPuuids: ReadonlySet<LeaguePuuid>,
  trackedPuuids: ReadonlySet<LeaguePuuid>,
): LeaguePuuid | null {
  const puuid = participant.puuid;
  if (puuid === null) return null;
  if (seedPuuids.has(puuid) || trackedPuuids.has(puuid)) return null;
  if (participant.riotIdGameName === undefined) return null;
  return RiotIdSchema.safeParse(
    `${participant.riotIdGameName}#${participant.riotIdTagline}`,
  ).success
    ? puuid
    : null;
}

function groupSeedsByTeam(
  participants: readonly CachedMatchParticipant[],
  seedPuuids: ReadonlySet<LeaguePuuid>,
  inferredSeedNames: Map<LeaguePuuid, string>,
): Map<number, LeaguePuuid[]> {
  const seedsByTeam = new Map<number, LeaguePuuid[]>();
  for (const participant of participants) {
    if (participant.puuid === null || !seedPuuids.has(participant.puuid)) {
      continue;
    }
    const list = seedsByTeam.get(participant.teamId) ?? [];
    if (!list.includes(participant.puuid)) {
      list.push(participant.puuid);
    }
    seedsByTeam.set(participant.teamId, list);
    if (
      participant.riotIdGameName !== undefined &&
      !inferredSeedNames.has(participant.puuid)
    ) {
      inferredSeedNames.set(participant.puuid, participant.riotIdGameName);
    }
  }
  return seedsByTeam;
}

function upsertCandidateTally(params: {
  perPuuid: Map<LeaguePuuid, CandidateTally>;
  puuid: LeaguePuuid;
  participant: CachedMatchParticipant;
  seedsOnTeam: readonly LeaguePuuid[];
  round: ScannedMatchRound;
}): void {
  const { perPuuid, puuid, participant, seedsOnTeam, round } = params;
  const gameName = participant.riotIdGameName ?? "";
  const existing = perPuuid.get(puuid);
  if (existing === undefined) {
    perPuuid.set(puuid, {
      gameName,
      tagLine: participant.riotIdTagline,
      region: round.region,
      gamesTogether: 1,
      pairGames: seedsOnTeam.length,
      sharedSeedPuuids: new Set(seedsOnTeam),
      lastPlayedMs: round.summary.gameEndTimestamp,
      lastMatchId: round.summary.matchId,
    });
    return;
  }
  existing.gamesTogether += 1;
  existing.pairGames += seedsOnTeam.length;
  for (const seedPuuid of seedsOnTeam) {
    existing.sharedSeedPuuids.add(seedPuuid);
  }
  if (round.summary.gameEndTimestamp >= existing.lastPlayedMs) {
    existing.lastPlayedMs = round.summary.gameEndTimestamp;
    existing.lastMatchId = round.summary.matchId;
    existing.gameName = gameName;
    existing.tagLine = participant.riotIdTagline;
    existing.region = round.region;
  }
}

/**
 * Pure aggregation over scanned match summaries.
 */
export function aggregateSocialGraph(input: {
  rounds: readonly ScannedMatchRound[];
  seedPuuids: ReadonlySet<LeaguePuuid>;
  seedAliases: ReadonlyMap<LeaguePuuid, string>;
  trackedPuuids: ReadonlySet<LeaguePuuid>;
  topN: number;
}): SocialGraphSuggestionRow[] {
  const perPuuid = new Map<LeaguePuuid, CandidateTally>();
  const inferredSeedNames = new Map<LeaguePuuid, string>();

  for (const round of input.rounds) {
    if (round.summary.isUserLobby) continue;
    const seedsByTeam = groupSeedsByTeam(
      round.summary.participants,
      input.seedPuuids,
      inferredSeedNames,
    );
    if (seedsByTeam.size === 0) continue;

    const seenInMatch = new Set<LeaguePuuid>();
    for (const participant of round.summary.participants) {
      const seedsOnTeam = seedsByTeam.get(participant.teamId);
      if (seedsOnTeam === undefined || seedsOnTeam.length === 0) continue;
      const puuid = suggestibleParticipantPuuid(
        participant,
        input.seedPuuids,
        input.trackedPuuids,
      );
      if (puuid === null || seenInMatch.has(puuid)) continue;
      seenInMatch.add(puuid);
      upsertCandidateTally({
        perPuuid,
        puuid,
        participant,
        seedsOnTeam,
        round,
      });
    }
  }

  return [...perPuuid.entries()]
    .map(([puuid, row]) => {
      const sharedWithAliases = [
        ...new Set(
          [...row.sharedSeedPuuids].map(
            (seedPuuid) =>
              input.seedAliases.get(seedPuuid) ??
              inferredSeedNames.get(seedPuuid) ??
              seedPuuid.slice(0, 8),
          ),
        ),
      ].toSorted(compareStrings);
      const sharedWithCount = row.sharedSeedPuuids.size;
      const score = candidateRankScore({
        gamesTogether: row.gamesTogether,
        pairGames: row.pairGames,
        sharedWithCount,
      });
      return {
        puuid,
        gameName: row.gameName,
        tagLine: row.tagLine,
        riotId: `${row.gameName}#${row.tagLine}`,
        suggestedAlias: row.gameName,
        region: row.region,
        gamesTogether: row.gamesTogether,
        sharedWithCount,
        sharedWithAliases,
        lastPlayedMs: row.lastPlayedMs,
        lastMatchId: row.lastMatchId,
        score,
      };
    })
    .toSorted(
      (left, right) =>
        right.score - left.score ||
        right.sharedWithCount - left.sharedWithCount ||
        right.gamesTogether - left.gamesTogether ||
        right.lastPlayedMs - left.lastPlayedMs ||
        compareStrings(left.lastMatchId, right.lastMatchId) ||
        compareStrings(left.puuid, right.puuid),
    )
    .slice(0, input.topN)
    .map(
      ({
        puuid,
        gameName,
        tagLine,
        riotId,
        suggestedAlias,
        region,
        gamesTogether,
        sharedWithCount,
        sharedWithAliases,
        lastPlayedMs,
      }) => ({
        puuid,
        gameName,
        tagLine,
        riotId,
        suggestedAlias,
        region,
        gamesTogether,
        sharedWithCount,
        sharedWithAliases,
        lastPlayedMs,
      }),
    );
}

/**
 * Merge newly discovered hop suggestions into prior unadded suggestions.
 */
export function mergeSocialGraphSuggestions(
  previous: readonly SocialGraphSuggestionRow[],
  incoming: readonly SocialGraphSuggestionRow[],
  excludePuuids: ReadonlySet<LeaguePuuid>,
  topN = MAX_TOP_N,
): SocialGraphSuggestionRow[] {
  const byPuuid = new Map<LeaguePuuid, SocialGraphSuggestionRow>();
  for (const item of previous) {
    if (!excludePuuids.has(item.puuid)) {
      byPuuid.set(item.puuid, item);
    }
  }
  for (const item of incoming) {
    if (excludePuuids.has(item.puuid)) continue;
    const existing = byPuuid.get(item.puuid);
    if (existing === undefined) {
      byPuuid.set(item.puuid, item);
      continue;
    }
    const aliases = [
      ...new Set([...existing.sharedWithAliases, ...item.sharedWithAliases]),
    ].toSorted(compareStrings);
    const newer = item.lastPlayedMs >= existing.lastPlayedMs ? item : existing;
    byPuuid.set(item.puuid, {
      ...newer,
      gamesTogether: existing.gamesTogether + item.gamesTogether,
      sharedWithCount: Math.max(
        aliases.length,
        existing.sharedWithCount,
        item.sharedWithCount,
      ),
      sharedWithAliases: aliases,
      lastPlayedMs: Math.max(existing.lastPlayedMs, item.lastPlayedMs),
    });
  }

  return [...byPuuid.values()]
    .toSorted((left, right) => {
      const leftScore = candidateRankScore({
        gamesTogether: left.gamesTogether,
        pairGames: left.gamesTogether * left.sharedWithCount,
        sharedWithCount: left.sharedWithCount,
      });
      const rightScore = candidateRankScore({
        gamesTogether: right.gamesTogether,
        pairGames: right.gamesTogether * right.sharedWithCount,
        sharedWithCount: right.sharedWithCount,
      });
      return (
        rightScore - leftScore ||
        right.sharedWithCount - left.sharedWithCount ||
        right.gamesTogether - left.gamesTogether ||
        right.lastPlayedMs - left.lastPlayedMs ||
        compareStrings(left.puuid, right.puuid)
      );
    })
    .slice(0, topN);
}

async function readSingleS3Match(
  riotMatchId: RiotMatchId,
  matchObjectKey: string,
): Promise<CachedMatchSummary | null> {
  const buffer = await loadS3BufferOrNull({
    key: matchObjectKey,
    onError: (error) => {
      logger.warn(
        `[social-graph] Failed S3 read for ${riotMatchId}; falling back to Riot`,
        error,
      );
    },
  });
  if (buffer === null) return null;
  try {
    const parsedJson: unknown = JSON.parse(buffer.toString("utf8"));
    const parsed = RawMatchSchema.safeParse(parsedJson);
    return parsed.success ? summarizeRawMatch(parsed.data, riotMatchId) : null;
  } catch {
    return null;
  }
}

export async function readMatchesFromS3Storage(
  matchIds: readonly RiotMatchId[],
): Promise<Map<RiotMatchId, CachedMatchSummary>> {
  const result = new Map<RiotMatchId, CachedMatchSummary>();
  if (matchIds.length === 0) return result;

  let observations: { riotMatchId: string; matchObjectKey: string | null }[];
  try {
    observations = await prisma.matchObservation.findMany({
      where: {
        riotMatchId: { in: [...matchIds] },
        matchObjectKey: { not: null },
      },
      select: { riotMatchId: true, matchObjectKey: true },
    });
  } catch (error) {
    logger.warn(
      "[social-graph] Failed to query MatchObservation keys; falling back to Riot",
      error,
    );
    return result;
  }

  const withKeys: { riotMatchId: RiotMatchId; matchObjectKey: string }[] = [];
  for (const row of observations) {
    if (row.matchObjectKey === null) continue;
    const parsedId = RiotMatchIdSchema.safeParse(row.riotMatchId);
    if (parsedId.success) {
      withKeys.push({
        riotMatchId: parsedId.data,
        matchObjectKey: row.matchObjectKey,
      });
    }
  }

  for (let index = 0; index < withKeys.length; index += S3_READ_CONCURRENCY) {
    const batch = withKeys.slice(index, index + S3_READ_CONCURRENCY);
    const loaded = await Promise.all(
      batch.map((row) =>
        readSingleS3Match(row.riotMatchId, row.matchObjectKey),
      ),
    );
    for (const summary of loaded) {
      if (summary !== null) {
        result.set(summary.matchId, summary);
      }
    }
  }
  return result;
}
