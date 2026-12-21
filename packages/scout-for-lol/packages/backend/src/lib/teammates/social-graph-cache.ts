/**
 * In-memory TTL participant cache, raw-match summarizer, and S3 archive reader
 * for the social graph engine.
 */

import {
  LeaguePuuidSchema,
  RawMatchSchema,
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

export type ScannedMatchRound = {
  readonly summary: CachedMatchSummary;
  readonly region: Region;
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
