import * as Sentry from "@sentry/bun";
import {
  filterNewMatches,
  getRecentMatchIds,
} from "#src/league/api/match-history.ts";
import {
  getLastProcessedMatch,
  updateLastCheckedAt,
} from "#src/database/account-cursors.ts";
import { createLogger } from "#src/logger.ts";
import { recoverMissedMatches } from "#src/league/tasks/postmatch/gap-recovery.ts";
import type { RiotMatchId } from "@scout-for-lol/data/index.ts";
import type { PollableRiotAccount } from "#src/database/tenancy/scope.ts";
import { matchHistoryReadCount } from "#src/league/tasks/postmatch/match-discovery-selection.ts";
import { calculatePollingInterval } from "#src/utils/polling-intervals.ts";
import { scoutMatchHistoryUnavailableTotal } from "#src/metrics/match-history.ts";

const logger = createLogger("postmatch-match-history-collection");

/**
 * How long one pass may spend asking for match lists. The pass runs inside a
 * 90-second activity and still has to fetch the new games. A pass cut off by
 * that deadline loses the games it found after marking their players checked,
 * and a quiet player's next check can be 15 minutes away. Stopping early keeps
 * them, and the players not reached stay first in line for the next pass.
 */
const LIST_READ_BUDGET_MS = 45_000;

export type PlayerWithMatchIds = {
  account: PollableRiotAccount;
  matchIds: RiotMatchId[];
  backfillMatchIds: RiotMatchId[];
};

/**
 * `unavailable` means Riot gave no answer for this account. The Riot call has
 * already recorded why; the account stays unchecked for the next poll.
 */
type PlayerCollection =
  | { kind: "unavailable" }
  | { kind: "checked"; matches: PlayerWithMatchIds | undefined };

async function collectNewMatchesForPlayer(
  account: PollableRiotAccount,
  currentTime: Date,
  requiredForActiveDare: boolean,
): Promise<PlayerCollection> {
  const { puuid, lastMatchTime, lastCheckedAt } = account;
  const interval = calculatePollingInterval(lastMatchTime, currentTime);
  logger.info(
    `[${puuid}] 🔍 Checking match history (interval: ${interval.toString()}min, last match: ${lastMatchTime ? lastMatchTime.toISOString() : "never"}, last checked: ${lastCheckedAt ? lastCheckedAt.toISOString() : "never"})`,
  );

  const lastProcessedMatchId = await getLastProcessedMatch(puuid);
  // A mandatory Dare target must retain the whole contract evidence bound.
  // Otherwise games that finish after this poll's watermark can crowd older,
  // still-unobserved evidence out of the ordinary five-match history read.
  const recentMatchIds = await getRecentMatchIds(
    account,
    matchHistoryReadCount(requiredForActiveDare),
  );
  if (recentMatchIds === undefined) return { kind: "unavailable" };
  await updateLastCheckedAt(puuid, currentTime);
  if (recentMatchIds.length === 0) {
    logger.info(`[${puuid}] ℹ️  No recent matches found`);
    return { kind: "checked", matches: undefined };
  }

  const { matchIds: newMatchIds, gapDetected } = filterNewMatches(
    recentMatchIds,
    lastProcessedMatchId,
  );
  if (newMatchIds.length === 0) {
    logger.info(`[${puuid}] ✅ No new matches to process`);
    return { kind: "checked", matches: undefined };
  }

  const recovered = gapDetected
    ? await recoverMissedMatches({
        player: account,
        fallbackMatchIds: newMatchIds,
        requiredForActiveDare,
        lastProcessedMatchId,
        lastProcessedMatchTime: account.lastMatchTime,
      })
    : { discordMatchIds: newMatchIds, backfillMatchIds: [] };
  logger.info(
    `[${puuid}] 🆕 Found ${recovered.discordMatchIds.length.toString()} new match(es) for Discord: ${recovered.discordMatchIds.join(", ")}`,
  );
  return {
    kind: "checked",
    matches: {
      account,
      matchIds: recovered.discordMatchIds,
      backfillMatchIds: recovered.backfillMatchIds,
    },
  };
}

/**
 * Check one account. `answered: false` means this poll learned nothing for
 * it: expected unavailability is counted, anything else is reported.
 */
async function checkPlayer(
  account: PollableRiotAccount,
  currentTime: Date,
  requiredForActiveDare: boolean,
): Promise<
  | { answered: false }
  | { answered: true; matches: PlayerWithMatchIds | undefined }
> {
  try {
    const collection = await collectNewMatchesForPlayer(
      account,
      currentTime,
      requiredForActiveDare,
    );
    if (collection.kind === "checked") {
      return { answered: true, matches: collection.matches };
    }
    logger.warn(
      `[${account.puuid}] ⏭️  Match history is unavailable; leaving the account unchecked for the next poll`,
    );
    scoutMatchHistoryUnavailableTotal.inc({
      dare_required: requiredForActiveDare ? "true" : "false",
    });
  } catch (error) {
    logger.error(`[${account.puuid}] ❌ Error checking match history:`, error);
    Sentry.captureException(error, {
      tags: {
        source: "match-history-check",
        puuid: account.puuid,
      },
    });
  }
  return { answered: false };
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new Error("Post-match match discovery aborted");
}

export async function collectNewMatches(input: {
  playersToCheck: PollableRiotAccount[];
  currentTime: Date;
  requiredDarePuuids: ReadonlySet<string>;
  signal?: AbortSignal | undefined;
}): Promise<{
  complete: boolean;
  playersWithMatches: PlayerWithMatchIds[];
}> {
  const playersWithMatches: PlayerWithMatchIds[] = [];
  const startedAt = Date.now();

  for (const [index, account] of input.playersToCheck.entries()) {
    throwIfAborted(input.signal);
    const requiredForActiveDare = input.requiredDarePuuids.has(account.puuid);
    if (
      !requiredForActiveDare &&
      Date.now() - startedAt > LIST_READ_BUDGET_MS
    ) {
      logger.warn(
        `⏭️  Match list reads ran out of time; leaving ${(input.playersToCheck.length - index).toString()} account(s) for the next poll`,
      );
      break;
    }
    const check = await checkPlayer(
      account,
      input.currentTime,
      requiredForActiveDare,
    );
    if (!check.answered) {
      // An active Dare's evidence bound cannot be judged without this account.
      if (requiredForActiveDare) {
        return { complete: false, playersWithMatches: [] };
      }
      continue;
    }
    if (check.matches !== undefined) playersWithMatches.push(check.matches);
  }

  return { complete: true, playersWithMatches };
}
