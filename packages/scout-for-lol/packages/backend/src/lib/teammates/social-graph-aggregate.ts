/**
 * Pure aggregation, ranking, hop-merging, and alias-disambiguation helpers
 * for the multi-hop social graph engine.
 */

import {
  RiotIdSchema,
  disambiguateSuggestionAliases,
  type LeaguePuuid,
  type Region,
  type RiotMatchId,
} from "@scout-for-lol/data";
import type {
  CachedMatchParticipant,
  ScannedMatchRound,
} from "#src/lib/teammates/social-graph-cache.ts";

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
  matchedMatchIds?: string[] | undefined;
};

type CandidateTally = {
  gameName: string;
  tagLine: string;
  region: Region;
  gamesTogether: number;
  pairGames: number;
  sharedSeedPuuids: Set<LeaguePuuid>;
  matchedMatchIds: Set<RiotMatchId>;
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
      matchedMatchIds: new Set([round.summary.matchId]),
      lastPlayedMs: round.summary.gameEndTimestamp,
      lastMatchId: round.summary.matchId,
    });
    return;
  }
  if (!existing.matchedMatchIds.has(round.summary.matchId)) {
    existing.matchedMatchIds.add(round.summary.matchId);
    existing.gamesTogether += 1;
    existing.pairGames += seedsOnTeam.length;
  }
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
  existingAliases?: ReadonlySet<string>;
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

  const ranked = [...perPuuid.entries()]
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
        matchedMatchIds: [...row.matchedMatchIds].toSorted(compareStrings),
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
        matchedMatchIds,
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
        matchedMatchIds,
      }),
    );

  return disambiguateSuggestionAliases(ranked, input.existingAliases);
}

function combineSuggestionRow(
  existing: SocialGraphSuggestionRow,
  item: SocialGraphSuggestionRow,
): SocialGraphSuggestionRow {
  const aliases = [
    ...new Set([...existing.sharedWithAliases, ...item.sharedWithAliases]),
  ].toSorted(compareStrings);
  const newer = item.lastPlayedMs >= existing.lastPlayedMs ? item : existing;
  const hasExactMatchIds =
    existing.matchedMatchIds !== undefined &&
    item.matchedMatchIds !== undefined;
  const mergedMatchIds = hasExactMatchIds
    ? [
        ...new Set([
          ...(existing.matchedMatchIds ?? []),
          ...(item.matchedMatchIds ?? []),
        ]),
      ].toSorted(compareStrings)
    : undefined;
  return {
    ...newer,
    gamesTogether:
      mergedMatchIds === undefined
        ? existing.gamesTogether + item.gamesTogether
        : mergedMatchIds.length,
    sharedWithCount: Math.max(
      aliases.length,
      existing.sharedWithCount,
      item.sharedWithCount,
    ),
    sharedWithAliases: aliases,
    lastPlayedMs: Math.max(existing.lastPlayedMs, item.lastPlayedMs),
    ...(mergedMatchIds === undefined
      ? {}
      : { matchedMatchIds: mergedMatchIds }),
  };
}

/**
 * Merge newly discovered hop suggestions into prior unadded suggestions
 * without double-counting shared matches across hops.
 */
export function mergeSocialGraphSuggestions(
  previous: readonly SocialGraphSuggestionRow[],
  incoming: readonly SocialGraphSuggestionRow[],
  excludePuuids: ReadonlySet<LeaguePuuid>,
  options?: { topN?: number; existingAliases?: ReadonlySet<string> },
): SocialGraphSuggestionRow[] {
  const topN = options?.topN ?? MAX_TOP_N;
  const byPuuid = new Map<LeaguePuuid, SocialGraphSuggestionRow>();
  for (const item of [...previous, ...incoming]) {
    if (excludePuuids.has(item.puuid)) continue;
    const existing = byPuuid.get(item.puuid);
    byPuuid.set(
      item.puuid,
      existing === undefined ? item : combineSuggestionRow(existing, item),
    );
  }

  const merged = [...byPuuid.values()]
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

  return disambiguateSuggestionAliases(merged, options?.existingAliases);
}
