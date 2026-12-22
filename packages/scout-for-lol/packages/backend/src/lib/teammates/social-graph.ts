/**
 * Cache-first multi-hop social graph engine for Automatic Setup.
 *
 * Scans recent match histories for one or more seed accounts, deduplicates
 * Riot fetching across seeds and prior hops (`seenMatchIds`) while retaining
 * cached/archived summaries as mutual-friend evidence, and ranks candidate
 * teammates so mutual friends of 2+ tracked players float to the top.
 */

import { z } from "zod";
import {
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  RegionSchema,
  type DiscordGuildId,
  type LeaguePuuid,
  type RawMatch,
  type Region,
  type RiotMatchId,
} from "@scout-for-lol/data";
import { prisma } from "#src/database/index.ts";
import { getRecentMatchIds } from "#src/league/api/match-history.ts";
import { fetchMatchData } from "#src/league/tasks/postmatch/match-data-fetcher.ts";
import { recentClientRounds } from "#src/lib/teammates/client-rounds.ts";
import { aggregateSocialGraph } from "#src/lib/teammates/social-graph-aggregate.ts";
import {
  createParticipantCache,
  readMatchesFromS3Storage,
  summarizeRawMatch,
  type CachedMatchSummary,
  type ParticipantCache,
  type ScannedMatchRound,
} from "#src/lib/teammates/social-graph-cache.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("teammate-social-graph");

const DEFAULT_MATCH_COUNT_PER_SEED = 50;
const MAX_MATCH_COUNT_PER_SEED = 50;
const DEFAULT_MAX_NEW_RIOT_FETCHES = 60;
const MAX_NEW_RIOT_FETCHES = 100;
const DEFAULT_TOP_N = 15;
const MAX_TOP_N = 25;
const MAX_SEEDS = 25;
const MAX_SEEN_MATCH_IDS = 2000;
const RIOT_FETCH_CONCURRENCY = 5;

export const SocialGraphSeedAccountSchema = z.object({
  puuid: LeaguePuuidSchema,
  region: RegionSchema,
  alias: z.string().trim().min(1).max(100).optional(),
});

export type SocialGraphSeedAccount = z.infer<
  typeof SocialGraphSeedAccountSchema
>;

export const ExpandSocialGraphInputSchema = z.object({
  guildId: DiscordGuildIdSchema,
  seedAccounts: z.array(SocialGraphSeedAccountSchema).min(1).max(MAX_SEEDS),
  seenMatchIds: z.array(z.string().min(1)).max(MAX_SEEN_MATCH_IDS).default([]),
  matchCountPerSeed: z
    .number()
    .int()
    .min(1)
    .max(MAX_MATCH_COUNT_PER_SEED)
    .default(DEFAULT_MATCH_COUNT_PER_SEED),
  maxNewRiotFetches: z
    .number()
    .int()
    .min(0)
    .max(MAX_NEW_RIOT_FETCHES)
    .default(DEFAULT_MAX_NEW_RIOT_FETCHES),
  topN: z.number().int().min(1).max(MAX_TOP_N).default(DEFAULT_TOP_N),
});

export type ExpandSocialGraphInput = z.input<
  typeof ExpandSocialGraphInputSchema
>;

export const SocialGraphSuggestionSchema = z.object({
  puuid: LeaguePuuidSchema,
  gameName: z.string(),
  tagLine: z.string(),
  riotId: z.string(),
  suggestedAlias: z.string(),
  region: RegionSchema,
  gamesTogether: z.number().int(),
  sharedWithCount: z.number().int(),
  sharedWithAliases: z.array(z.string()),
  lastPlayedMs: z.number().int(),
  matchedMatchIds: z.array(z.string()).optional(),
});

export type SocialGraphSuggestion = z.infer<typeof SocialGraphSuggestionSchema>;

export const ExpandSocialGraphResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("ok"),
    suggestions: z.array(SocialGraphSuggestionSchema),
    /** Match IDs newly scanned in this hop (pass back in `seenMatchIds` next hop). */
    scannedMatchIds: z.array(z.string()),
    newRiotFetches: z.number().int(),
    budgetExhausted: z.boolean(),
  }),
  z.object({ kind: z.literal("no-matches") }),
  z.object({ kind: z.literal("riot-unavailable") }),
]);

export type ExpandSocialGraphResult = z.infer<
  typeof ExpandSocialGraphResultSchema
>;

const sharedParticipantCache = createParticipantCache();

export function clearSocialGraphParticipantCache(): void {
  sharedParticipantCache.clear();
}

type MatchIdEntry = { readonly matchId: RiotMatchId; readonly region: Region };
type NormalizedSeed = { puuid: LeaguePuuid; region: Region; alias: string };

export type SocialGraphDeps = {
  readonly cache: ParticipantCache;
  readonly loadTrackedAccounts: (
    guildId: DiscordGuildId,
  ) => Promise<{ puuid: LeaguePuuid; alias: string }[]>;
  readonly loadExistingAliases?: (guildId: DiscordGuildId) => Promise<string[]>;
  readonly getSeedMatchIds: (
    seed: NormalizedSeed,
    count: number,
  ) => Promise<RiotMatchId[] | undefined>;
  readonly getClientRounds: (
    seeds: readonly { puuid: LeaguePuuid; region: Region }[],
    limit: number,
  ) => Promise<
    {
      readonly match: RawMatch;
      readonly region: Region;
      readonly matchId: RiotMatchId;
    }[]
  >;
  readonly readMatchesFromS3: (
    matchIds: readonly RiotMatchId[],
  ) => Promise<Map<RiotMatchId, CachedMatchSummary>>;
  readonly fetchMatchFromRiot: (
    matchId: RiotMatchId,
    region: Region,
  ) => Promise<RawMatch | undefined>;
};

function defaultSocialGraphDeps(): SocialGraphDeps {
  return {
    cache: sharedParticipantCache,
    loadTrackedAccounts: async (guildId) => {
      const players = await prisma.player.findMany({
        where: { serverId: guildId },
        include: { accounts: { select: { puuid: true } } },
      });
      return players.flatMap((player) =>
        player.accounts.map((account) => ({
          puuid: LeaguePuuidSchema.parse(account.puuid),
          alias: player.alias,
        })),
      );
    },
    loadExistingAliases: async (guildId) => {
      const players = await prisma.player.findMany({
        where: { serverId: guildId },
        select: { alias: true },
      });
      return players.map((player) => player.alias);
    },
    getSeedMatchIds: (seed, count) =>
      getRecentMatchIds(
        {
          alias: seed.alias,
          league: {
            leagueAccount: { puuid: seed.puuid, region: seed.region },
          },
        },
        count,
        "interactive",
      ),
    getClientRounds: (seeds, limit) => recentClientRounds(seeds, limit),
    readMatchesFromS3: readMatchesFromS3Storage,
    fetchMatchFromRiot: (matchId, region) =>
      fetchMatchData(matchId, region, "return_undefined", {
        priority: "interactive",
      }),
  };
}

function dedupeSeeds(
  seeds: readonly SocialGraphSeedAccount[],
  trackedAliases: ReadonlyMap<LeaguePuuid, string>,
): {
  uniqueSeeds: NormalizedSeed[];
  seedPuuids: Set<LeaguePuuid>;
  seedAliases: Map<LeaguePuuid, string>;
} {
  const uniqueSeeds: NormalizedSeed[] = [];
  const seedPuuids = new Set<LeaguePuuid>();
  const seedAliases = new Map<LeaguePuuid, string>();
  for (const seed of seeds) {
    if (seedPuuids.has(seed.puuid)) continue;
    seedPuuids.add(seed.puuid);
    const alias =
      seed.alias ?? trackedAliases.get(seed.puuid) ?? seed.puuid.slice(0, 8);
    seedAliases.set(seed.puuid, alias);
    uniqueSeeds.push({ puuid: seed.puuid, region: seed.region, alias });
  }
  return { uniqueSeeds, seedPuuids, seedAliases };
}

function interleaveAndDedupeMatchIds(
  seeds: readonly { readonly region: Region }[],
  idLists: readonly (readonly RiotMatchId[] | undefined)[],
): MatchIdEntry[] {
  const queues = seeds.map((seed, index) => ({
    ids: [...(idLists[index] ?? [])],
    region: seed.region,
  }));
  const seen = new Set<RiotMatchId>();
  const entries: MatchIdEntry[] = [];
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const queue of queues) {
      const matchId = queue.ids.shift();
      if (matchId === undefined) continue;
      progressed = true;
      if (seen.has(matchId)) continue;
      seen.add(matchId);
      entries.push({ matchId, region: queue.region });
    }
  }
  return entries;
}

async function resolveMatchSummaries(params: {
  riotEntries: readonly MatchIdEntry[];
  seenSet: ReadonlySet<string>;
  maxNewRiotFetches: number;
  deps: SocialGraphDeps;
}): Promise<{
  rounds: ScannedMatchRound[];
  newRiotFetches: number;
  budgetExhausted: boolean;
}> {
  const { riotEntries, seenSet, maxNewRiotFetches, deps } = params;
  const rounds: ScannedMatchRound[] = [];

  // Layer 1: 30m in-memory participant cache (checked for both new & seen matches).
  const afterMemoryMisses: MatchIdEntry[] = [];
  for (const entry of riotEntries) {
    const cached = deps.cache.get(entry.matchId);
    if (cached === undefined) {
      afterMemoryMisses.push(entry);
    } else {
      rounds.push({ summary: cached, region: entry.region });
    }
  }

  // Layer 2: existing S3 raw match storage via MatchObservation.
  const s3Matches = await deps.readMatchesFromS3(
    afterMemoryMisses.map((entry) => entry.matchId),
  );
  const riotMisses: MatchIdEntry[] = [];
  for (const entry of afterMemoryMisses) {
    const s3Summary = s3Matches.get(entry.matchId);
    if (s3Summary !== undefined) {
      deps.cache.set(s3Summary);
      rounds.push({ summary: s3Summary, region: entry.region });
    } else if (!seenSet.has(entry.matchId)) {
      // Previously seen matches never spend Riot API budget again.
      riotMisses.push(entry);
    }
  }

  // Layer 3: Riot API fetch with strict budget cap and bounded concurrency.
  const budgetExhausted = riotMisses.length > maxNewRiotFetches;
  const toFetch = riotMisses.slice(0, maxNewRiotFetches);
  let newRiotFetches = 0;

  for (let index = 0; index < toFetch.length; index += RIOT_FETCH_CONCURRENCY) {
    const batch = toFetch.slice(index, index + RIOT_FETCH_CONCURRENCY);
    newRiotFetches += batch.length;
    const results = await Promise.all(
      batch.map(async (entry) => ({
        entry,
        match: await deps.fetchMatchFromRiot(entry.matchId, entry.region),
      })),
    );
    for (const item of results) {
      if (item.match !== undefined) {
        const summary = summarizeRawMatch(item.match, item.entry.matchId);
        deps.cache.set(summary);
        rounds.push({ summary, region: item.entry.region });
      }
    }
  }

  return { rounds, newRiotFetches, budgetExhausted };
}

/**
 * Expand the social graph from one or more seed accounts in a guild.
 */
export async function expandSocialGraph(
  rawInput: ExpandSocialGraphInput,
  deps: SocialGraphDeps = defaultSocialGraphDeps(),
): Promise<ExpandSocialGraphResult> {
  const input = ExpandSocialGraphInputSchema.parse(rawInput);
  const seenSet = new Set<string>(input.seenMatchIds);

  const [trackedRows, guildAliases] = await Promise.all([
    deps.loadTrackedAccounts(input.guildId),
    deps.loadExistingAliases === undefined
      ? Promise.resolve<string[]>([])
      : deps.loadExistingAliases(input.guildId),
  ]);
  const trackedPuuids = new Set<LeaguePuuid>(
    trackedRows.map((row) => row.puuid),
  );
  const trackedAliases = new Map<LeaguePuuid, string>(
    trackedRows.map((row) => [row.puuid, row.alias]),
  );

  const { uniqueSeeds, seedPuuids, seedAliases } = dedupeSeeds(
    input.seedAccounts,
    trackedAliases,
  );
  const existingAliases = new Set<string>([
    ...guildAliases,
    ...trackedRows.map((row) => row.alias),
    ...seedAliases.values(),
  ]);

  const [idLists, clientRounds] = await Promise.all([
    Promise.all(
      uniqueSeeds.map((seed) =>
        deps.getSeedMatchIds(seed, input.matchCountPerSeed),
      ),
    ),
    deps.getClientRounds(uniqueSeeds, input.matchCountPerSeed),
  ]);

  if (idLists.every((ids) => ids === undefined) && clientRounds.length === 0) {
    logger.warn(
      `[social-graph] Riot unavailable for guild ${input.guildId} (${uniqueSeeds.length.toString()} seeds)`,
    );
    return { kind: "riot-unavailable" };
  }

  const allRiotEntries = interleaveAndDedupeMatchIds(uniqueSeeds, idLists);
  if (allRiotEntries.length + clientRounds.length === 0) {
    return { kind: "no-matches" };
  }

  const clientByMatchId = new Map<RiotMatchId, ScannedMatchRound>();
  for (const round of clientRounds) {
    if (clientByMatchId.has(round.matchId)) continue;
    const summary = summarizeRawMatch(round.match, round.matchId);
    deps.cache.set(summary);
    clientByMatchId.set(round.matchId, { summary, region: round.region });
  }

  const riotEntries = allRiotEntries.filter(
    (entry) => !clientByMatchId.has(entry.matchId),
  );
  const resolved = await resolveMatchSummaries({
    riotEntries,
    seenSet,
    maxNewRiotFetches: input.maxNewRiotFetches,
    deps,
  });

  const scannedRounds = [...clientByMatchId.values(), ...resolved.rounds];
  if (scannedRounds.length === 0 && resolved.newRiotFetches > 0) {
    logger.warn(
      `[social-graph] All ${resolved.newRiotFetches.toString()} Riot fetches failed for guild ${input.guildId}`,
    );
    return { kind: "riot-unavailable" };
  }

  const suggestions = aggregateSocialGraph({
    rounds: scannedRounds,
    seedPuuids,
    seedAliases,
    trackedPuuids,
    existingAliases,
    topN: input.topN,
  });

  return {
    kind: "ok",
    suggestions,
    scannedMatchIds: scannedRounds
      .map((round) => round.summary.matchId)
      .filter((id) => !seenSet.has(id)),
    newRiotFetches: resolved.newRiotFetches,
    budgetExhausted: resolved.budgetExhausted,
  };
}
