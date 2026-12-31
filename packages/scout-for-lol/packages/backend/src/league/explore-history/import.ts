import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import { z } from "zod";
import {
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  platformToRegionalRoute,
} from "@scout-for-lol/data";
import {
  ScoutExploreHistoryInputSchema,
  ScoutExploreHistoryResultSchema,
  type ScoutExploreHistoryInput,
  type ScoutExploreHistoryResult,
} from "@scout-for-lol/temporal";
import { riotClient } from "#src/league/api/api.ts";
import { callRiotOrThrow } from "#src/league/api/riot-call.ts";
import { fetchInitialMatch } from "#src/league/initial-history/riot.ts";
import { recordMatchForReportStore } from "#src/report-store/live-ingest.ts";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import { withDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import { bindParams } from "#src/reports/duckdb/lake/statement.ts";
import {
  buildMatchDimensionSource,
  listParam,
  withLakeQueryRetry,
} from "#src/reports/duckdb/lake.ts";
import { runSettledWorkers } from "#src/league/explore-history/worker-pool.ts";
import { ALL_POPULATION } from "#src/reports/duckdb/lake/all-population.ts";

const MAX_PARALLEL_MATCH_READS = 5;

const KnownMatchRowSchema = z.object({ match_id: RiotMatchIdSchema });

async function fetchKnownMatchIds(
  matchIds: RiotMatchId[],
  purpose: ScoutExploreHistoryInput["purpose"],
): Promise<Set<string>> {
  if (matchIds.length === 0) return new Set();
  return await withLakeQueryRetry(resolveLakeDir(), async (files) => {
    // A crawled game already answers a global question, so it is not fetched
    // from Riot again. It stays crawl-only: the import does not copy it into
    // the tracked lake, and retention drops it with its crawl day. "My games"
    // never reads the crawl, so for someone's own import only a tracked game
    // is there already, and the rest are fetched like any other.
    const source = buildMatchDimensionSource(
      files,
      { sql: "match_id IN (SELECT unnest(?))", params: [listParam(matchIds)] },
      purpose === "own_games" ? {} : { population: ALL_POPULATION },
    );
    if (source === undefined) return new Set();
    return await withDuckDBConnection(async (session) => {
      const rows = await session.run(
        `SELECT DISTINCT match_id FROM (${source.sql})`,
        bindParams(session, source.params),
      );
      return new Set(
        rows.map((row) => KnownMatchRowSchema.parse(row).match_id),
      );
    });
  });
}

async function fetchMatchIds(
  input: ScoutExploreHistoryInput,
): Promise<RiotMatchId[]> {
  const puuid = LeaguePuuidSchema.parse(input.puuid);
  return await callRiotOrThrow(
    {
      source: "explore-on-demand-list",
      schema: z.array(RiotMatchIdSchema).max(input.requestedMatches),
      context: { region: input.region },
      bugsink: true,
    },
    () =>
      riotClient.match.list(
        puuid,
        platformToRegionalRoute(input.region),
        { count: input.requestedMatches, type: input.matchType ?? "ranked" },
        { maxRetries: 0, priority: "interactive" },
      ),
  );
}

/**
 * Fetch and permanently ingest the newest requested games for one account.
 *
 * The shared Riot client owns rate limiting. This extra five-worker bound
 * prevents one Explore question from consuming every available in-process
 * request slot while still keeping a hundred-game acquisition interactive.
 */
export async function importExploreRankedHistory(
  rawInput: ScoutExploreHistoryInput,
): Promise<ScoutExploreHistoryResult> {
  const input = ScoutExploreHistoryInputSchema.parse(rawInput);
  const matchIds = await fetchMatchIds(input);
  const knownMatchIds = await fetchKnownMatchIds(matchIds, input.purpose);
  const missingMatchIds = matchIds.filter(
    (matchId) => !knownMatchIds.has(matchId),
  );
  let nextIndex = 0;
  let ingested = 0;
  let skipped = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      const matchId = missingMatchIds[index];
      if (matchId === undefined) return;
      const match = await fetchInitialMatch({
        matchId: matchId,
        region: input.region,
        priority: "interactive",
      });
      if (match === null) {
        skipped += 1;
        continue;
      }
      const stored = await recordMatchForReportStore({
        match,
        source: "explore_on_demand",
        trackedPlayerAliases: [],
      });
      if (!stored.stored || !stored.staged) {
        throw new Error(
          `Explore history match ${matchId} was not stored and staged`,
        );
      }
      ingested += 1;
    }
  };

  await runSettledWorkers(
    Math.min(MAX_PARALLEL_MATCH_READS, missingMatchIds.length),
    worker,
  );
  return ScoutExploreHistoryResultSchema.parse({
    requested: input.requestedMatches,
    found: matchIds.length,
    alreadyAvailable: knownMatchIds.size,
    ingested,
    skipped,
  });
}
