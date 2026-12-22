import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { riotClient } from "#src/league/api/api.ts";
import { getPollableRiotAccounts } from "#src/database/player-accounts.ts";
import type { PollableRiotAccount } from "#src/database/tenancy/scope.ts";
import { fetchMatchData } from "#src/league/tasks/postmatch/match-data-fetcher.ts";
import {
  RiotMatchIdSchema,
  LeaguePuuidSchema,
  platformToRegionalRoute,
  type RiotMatchId,
  type Region,
} from "@scout-for-lol/data";
import { createLogger } from "#src/logger.ts";
import {
  backfillMatchesTotal,
  downtimeDetectedTotal,
} from "#src/metrics/index.ts";
import { z } from "zod";
import { callRiotOrUndefined } from "#src/league/api/riot-call.ts";
import * as Sentry from "@sentry/bun";
import { recordMatchForReportStore } from "#src/report-store/live-ingest.ts";
import { admitMatchEvidence } from "#src/evidence/admission.ts";

const logger = createLogger("backfill-to-s3");

const DELAY_BETWEEN_MATCH_FETCHES_MS = 1000;
const DELAY_BETWEEN_ACCOUNTS_MS = 2000;
const THIRTY_MINUTES_MS = 30 * 60 * 1000;
const MAX_MATCHES_PER_REQUEST = 100;

export type BackfillResult = {
  totalMatchesFound: number;
  totalMatchesSaved: number;
  totalMatchesFailed: number;
  accountsProcessed: number;
  /**
   * End of the window every account and match was fully archived through, or
   * undefined when nothing was scanned or any fetch failed. Only this may be
   * recorded as backfilled: the scan stops 30 minutes before `endTime`.
   */
  completeThrough: Date | undefined;
};

export type MatchHistoryTimeRangeQuery = {
  puuid: LeaguePuuid;
  region: Region;
  startTimeEpochSeconds: number;
  endTimeEpochSeconds: number;
  /**
   * Reject the whole range when any page is unavailable, instead of returning
   * the pages that did load. Required for Dare evidence, where a partial match
   * history is indistinguishable from a player who simply did not play.
   */
  requireComplete?: boolean;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function fetchMatchIdsForTimeRange(
  query: MatchHistoryTimeRangeQuery,
): Promise<RiotMatchId[]> {
  const {
    puuid,
    region,
    startTimeEpochSeconds,
    endTimeEpochSeconds,
    requireComplete,
  } = query;
  const regionalRoute = platformToRegionalRoute(region);
  const parsedPuuid = LeaguePuuidSchema.parse(puuid);
  const allMatchIds: RiotMatchId[] = [];
  let offset = 0;
  let hasMore = true;

  // Paginate through all matches in the time range
  while (hasMore) {
    const matchIds = await callRiotOrUndefined(
      {
        source: "backfill-match-list",
        schema: z.array(RiotMatchIdSchema),
        context: { puuid, region, offset },
      },
      () =>
        riotClient.match.list(
          parsedPuuid,
          regionalRoute,
          {
            startTime: startTimeEpochSeconds,
            endTime: endTimeEpochSeconds,
            count: MAX_MATCHES_PER_REQUEST,
            start: offset,
          },
          { priority: "backfill" },
        ),
    );

    if (matchIds === undefined) {
      if (requireComplete === true) {
        throw new Error(
          `Match-history page ${offset.toString()} is unavailable for required Dare target ${puuid}`,
        );
      }
      hasMore = false;
      continue;
    }

    allMatchIds.push(...matchIds);

    if (matchIds.length < MAX_MATCHES_PER_REQUEST) {
      hasMore = false;
      continue;
    }

    offset += MAX_MATCHES_PER_REQUEST;
    await sleep(DELAY_BETWEEN_MATCH_FETCHES_MS);
  }

  return allMatchIds;
}

async function collectBackfillMatches(
  accounts: readonly PollableRiotAccount[],
  startTimeEpochSeconds: number,
  endTimeEpochSeconds: number,
): Promise<{
  uniqueMatchIds: Set<RiotMatchId>;
  matchPuuids: Map<RiotMatchId, Set<LeaguePuuid>>;
  matchRegion: Map<RiotMatchId, Region>;
  accountsProcessed: number;
}> {
  const uniqueMatchIds = new Set<RiotMatchId>();
  const matchPuuids = new Map<RiotMatchId, Set<LeaguePuuid>>();
  const matchRegion = new Map<RiotMatchId, Region>();
  let accountsProcessed = 0;

  for (const account of accounts) {
    const { puuid, region } = account;
    logger.info(`[${puuid}] Fetching match history for backfill period`);

    try {
      const matchIds = await fetchMatchIdsForTimeRange({
        puuid,
        region,
        startTimeEpochSeconds,
        endTimeEpochSeconds,
      });

      logger.info(
        `[${puuid}] Found ${matchIds.length.toString()} matches in backfill window`,
      );

      for (const matchId of matchIds) {
        uniqueMatchIds.add(matchId);
        matchRegion.set(matchId, matchRegion.get(matchId) ?? region);
        const existing = matchPuuids.get(matchId) ?? new Set<LeaguePuuid>();
        existing.add(puuid);
        matchPuuids.set(matchId, existing);
      }

      accountsProcessed += 1;
    } catch (error) {
      logger.error(
        `[${puuid}] Error fetching match history for backfill:`,
        error,
      );
      Sentry.captureException(error, {
        tags: { source: "backfill-account", puuid },
      });
    }

    await sleep(DELAY_BETWEEN_ACCOUNTS_MS);
  }

  return { uniqueMatchIds, matchPuuids, matchRegion, accountsProcessed };
}

export async function backfillMatchesToS3(
  startTime: Date,
  endTime: Date,
): Promise<BackfillResult> {
  const result: BackfillResult = {
    totalMatchesFound: 0,
    totalMatchesSaved: 0,
    totalMatchesFailed: 0,
    accountsProcessed: 0,
    completeThrough: undefined,
  };

  downtimeDetectedTotal.inc({ severity: "backfill" });

  logger.info(
    `Starting S3 backfill from ${startTime.toISOString()} to ${endTime.toISOString()}`,
  );

  const accounts = await getPollableRiotAccounts();
  logger.info(
    `Found ${accounts.length.toString()} accounts to check for backfill`,
  );

  const startTimeEpochSeconds = Math.floor(startTime.getTime() / 1000);
  // Skip matches within last 30 min — let normal polling handle those
  const cutoffTime = new Date(endTime.getTime() - THIRTY_MINUTES_MS);
  const endTimeEpochSeconds = Math.floor(cutoffTime.getTime() / 1000);

  if (startTimeEpochSeconds >= endTimeEpochSeconds) {
    logger.info(
      "Downtime window too short for backfill after 30min cutoff, skipping",
    );
    return result;
  }

  const { uniqueMatchIds, matchPuuids, matchRegion, accountsProcessed } =
    await collectBackfillMatches(
      accounts,
      startTimeEpochSeconds,
      endTimeEpochSeconds,
    );
  result.accountsProcessed = accountsProcessed;

  result.totalMatchesFound = uniqueMatchIds.size;
  logger.info(
    `Found ${uniqueMatchIds.size.toString()} unique matches to backfill across ${result.accountsProcessed.toString()} accounts`,
  );

  // Fetch and save each match to S3
  for (const matchId of uniqueMatchIds) {
    try {
      const region = matchRegion.get(matchId);
      const trackedPuuids = [...(matchPuuids.get(matchId) ?? [])];

      if (!region) {
        logger.warn(`No region found for match ${matchId}, skipping`);
        result.totalMatchesFailed += 1;
        backfillMatchesTotal.inc({ status: "skipped" });
        continue;
      }

      const matchData = await fetchMatchData(
        matchId,
        region,
        "return_undefined",
        { priority: "backfill" },
      );

      if (!matchData) {
        logger.warn(`Could not fetch match data for ${matchId}, skipping`);
        result.totalMatchesFailed += 1;
        backfillMatchesTotal.inc({ status: "fetch_failed" });
        continue;
      }

      await admitMatchEvidence({
        matchId,
        completedAt: matchData.info.gameEndTimestamp,
        historical: true,
        riotHistoryListed: true,
      });
      await recordMatchForReportStore({
        match: matchData,
        source: "recovery_backfill",
        trackedPlayerAliases: trackedPuuids,
      });
      result.totalMatchesSaved += 1;
      backfillMatchesTotal.inc({ status: "saved" });

      logger.info(
        `Backfilled match ${matchId} to S3 (${result.totalMatchesSaved.toString()}/${uniqueMatchIds.size.toString()})`,
      );
    } catch (error) {
      logger.error(`Error backfilling match ${matchId}:`, error);
      result.totalMatchesFailed += 1;
      backfillMatchesTotal.inc({ status: "error" });
      Sentry.captureException(error, {
        tags: { source: "backfill-match", matchId },
      });
    }

    await sleep(DELAY_BETWEEN_MATCH_FETCHES_MS);
  }

  if (
    result.accountsProcessed === accounts.length &&
    result.totalMatchesFailed === 0
  ) {
    result.completeThrough = new Date(endTimeEpochSeconds * 1000);
  }

  logger.info(
    `Backfill complete: ${result.totalMatchesSaved.toString()} saved, ${result.totalMatchesFailed.toString()} failed out of ${result.totalMatchesFound.toString()} total`,
  );

  return result;
}
