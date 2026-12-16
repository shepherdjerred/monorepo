import { platformToRegionalRoute, type RiotMatchId } from "@scout-for-lol/data";
import {
  PlatformRouteSchema,
  type PlatformRoute,
} from "@scout-for-lol/domain/identity/routes.ts";
import { createLogger } from "#src/logger.ts";
import {
  crawlBudgetRefusalsTotal,
  crawlCommittedRawBytes,
  crawlDailyBudget,
  crawlEligibleFrontier,
  crawlFrontierSize,
  crawlMatchesCrawledTotal,
  crawlMatchesToday,
  crawlOldestEligibleAge,
  crawlTickDuration,
  crawlTickMatchAllowance as crawlTickMatchAllowanceGauge,
  crawlTicksTotal,
  crawlTickStopsTotal,
} from "#src/metrics/crawl.ts";
import {
  CRAWL_MAX_DEPTH,
  CRAWL_PLAYERS_PER_BATCH,
  CRAWL_TICK_DEADLINE_MS,
  crawlTickMatchAllowance,
  preferredCrawlDepth,
  utcDayKey,
  utcDayStart,
} from "./crawl-config.ts";
import type { CrawlRiotApi } from "./crawl-riot-client.ts";
import { encodeSegment, type EncodedSegment } from "./crawl-segment.ts";
import { seedFromTrackedMatches } from "./crawl-seed.ts";
import {
  CrawlErasureFenceError,
  type CommitInput,
  type CrawlObjectStore,
  type CrawlStore,
} from "./crawl-store.ts";
import {
  collectBatch,
  shouldStop,
  type BatchCollection,
  type StoredMatch,
  type TickState,
} from "./crawl-visit.ts";

const logger = createLogger("participant-crawl");

export type CrawlTickStatus =
  | "disabled"
  | "budget-exhausted"
  | "completed"
  | "rate-limited"
  | "upstream-error";

export type CrawlTickResult = {
  status: CrawlTickStatus;
  stopReason: CrawlTickStopReason;
  matchAllowance: number;
  seededObservations: number;
  admittedPlayers: number;
  playersVisited: number;
  matchesStored: number;
  segmentsWritten: number;
};

type CrawlTickStopReason =
  | "disabled"
  | "daily-budget"
  | "allowance-reached"
  | "frontier-empty"
  | "budget-deferred"
  | "deadline"
  | "rate-limited"
  | "upstream-error"
  | "no-progress";

export type CrawlDeps = {
  store: CrawlStore;
  riot: CrawlRiotApi;
  objects: CrawlObjectStore;
  /**
   * Hands a committed segment to the report lake's crawl inbox. Called only
   * after the commit, so the inbox never holds a segment PostgreSQL does not
   * list; a failure is logged and repaired by the nightly rebuild, which
   * re-derives any day whose ledger lacks a committed segment.
   */
  lakeInbox: (segment: EncodedSegment) => Promise<void>;
  now: () => Date;
  /** Waits out a short Riot budget refusal. */
  sleep: (milliseconds: number) => Promise<void>;
  enabled: () => boolean;
  dailyMatchBudget: () => number;
  /** Called between Riot calls so the activity can heartbeat. */
  heartbeat?: (() => void) | undefined;
};

function observeTick(
  result: CrawlTickResult,
  durationMs: number,
): CrawlTickResult {
  crawlTicksTotal.inc({ status: result.status });
  crawlTickStopsTotal.inc({ reason: result.stopReason });
  crawlTickDuration.observe({ reason: result.stopReason }, durationMs / 1000);
  crawlTickMatchAllowanceGauge.set(result.matchAllowance);
  return result;
}

export function idleTickResult(
  status: "disabled" | "budget-exhausted",
  durationMs: number,
): CrawlTickResult {
  return observeTick(
    {
      status,
      stopReason: status === "disabled" ? "disabled" : "daily-budget",
      matchAllowance: 0,
      seededObservations: 0,
      admittedPlayers: 0,
      playersVisited: 0,
      matchesStored: 0,
      segmentsWritten: 0,
    },
    durationMs,
  );
}

function stopReason(
  state: TickState,
  reachedAllowance: boolean,
  frontierEmpty: boolean,
  endedAt: Date,
): CrawlTickStopReason {
  if (state.rateLimited) return "rate-limited";
  if (state.upstreamError) return "upstream-error";
  if (reachedAllowance) return "allowance-reached";
  if (frontierEmpty) return "frontier-empty";
  if (endedAt.getTime() >= state.deadline) return "deadline";
  if (state.headroomExhausted) return "budget-deferred";
  return "no-progress";
}

function deferRegion(
  platform: PlatformRoute,
  deferredPlatforms: Set<string>,
): void {
  const region = platformToRegionalRoute(platform);
  for (const sibling of PlatformRouteSchema.options) {
    if (platformToRegionalRoute(sibling) === region)
      deferredPlatforms.add(sibling);
  }
}

/**
 * One crawl tick: seed from tracked matches, then claim and visit eligible
 * players in batches, committing raw segments and frontier state per batch,
 * until the Riot budget refuses for longer than the tick can wait, the
 * deadline passes, the frontier runs dry, or the tick's paced share of the
 * daily budget is stored. Expected external failures (a 429, an upstream
 * outage) end the tick quietly; a malformed Riot payload or a database error
 * fails loudly.
 */
export async function runCrawlTick(deps: CrawlDeps): Promise<CrawlTickResult> {
  const start = deps.now();
  if (!deps.enabled()) {
    return idleTickResult("disabled", 0);
  }
  const dayStart = utcDayStart(start);
  const crawledToday = await deps.store.matchesCrawledSince(dayStart);
  const budget = deps.dailyMatchBudget();
  crawlDailyBudget.set(budget);
  crawlMatchesToday.set(crawledToday);
  const remaining = budget - crawledToday;
  if (remaining <= 0) {
    crawlBudgetRefusalsTotal.inc({ reason: "daily-match-budget" });
    await recordStorageMetrics(deps, start);
    return idleTickResult(
      "budget-exhausted",
      deps.now().getTime() - start.getTime(),
    );
  }
  const allowance = crawlTickMatchAllowance(remaining, start);
  crawlTickMatchAllowanceGauge.set(allowance);

  // Read before any erased-player check, so the commit can tell whether an
  // erasure landed after the checks this batch makes.
  let erasureMark = await deps.store.erasureMark();
  const seed = await seedFromTrackedMatches(deps, start);
  const state: TickState = {
    rateLimited: false,
    upstreamError: false,
    headroomExhausted: false,
    deadline: start.getTime() + CRAWL_TICK_DEADLINE_MS,
  };
  const seenMatchIds = new Set<RiotMatchId>();
  const totals = { visits: 0, stored: 0, segments: 0 };
  const preferredDepth = preferredCrawlDepth(start);
  const deferredPlatforms = new Set<string>();
  let frontierEmpty = false;
  while (totals.stored < allowance && !shouldStop(deps, state)) {
    const players = await deps.store.claimEligible(
      start,
      CRAWL_PLAYERS_PER_BATCH,
      { preferredDepth, deferredPlatforms: [...deferredPlatforms] },
    );
    if (players.length === 0) {
      frontierEmpty = deferredPlatforms.size === 0;
      state.headroomExhausted = !frontierEmpty;
      break;
    }
    const collected = await collectBatch(deps, state, {
      now: start,
      players,
      matchCap: allowance - totals.stored,
      seenMatchIds,
    });
    totals.segments += await writeAndCommit(
      deps,
      start,
      erasureMark,
      collected,
    );
    totals.stored += collected.stored.length;
    totals.visits += collected.visits.length;
    recordMatchMetrics(collected.stored);
    if (collected.deferredPlatform !== undefined) {
      // Keep the uncompleted player eligible for a later scheduled tick.
      // The rest of this tick uses only independent Riot regions.
      deferRegion(collected.deferredPlatform, deferredPlatforms);
      state.headroomExhausted = false;
      erasureMark = await deps.store.erasureMark();
      continue;
    }
    // A batch that completed no visit would claim the same players again.
    if (collected.visits.length === 0) break;
    erasureMark = await deps.store.erasureMark();
  }
  const endedAt = deps.now();
  await recordStorageMetrics(deps, endedAt);
  if (totals.stored > 0) {
    crawlMatchesToday.set(await deps.store.matchesCrawledSince(dayStart));
  }

  const status: CrawlTickStatus = state.rateLimited
    ? "rate-limited"
    : state.upstreamError
      ? "upstream-error"
      : "completed";
  return observeTick(
    {
      status,
      stopReason: stopReason(
        state,
        totals.stored >= allowance,
        frontierEmpty,
        endedAt,
      ),
      matchAllowance: allowance,
      seededObservations: seed.observations,
      admittedPlayers: seed.admitted,
      playersVisited: totals.visits,
      matchesStored: totals.stored,
      segmentsWritten: totals.segments,
    },
    deps.now().getTime() - start.getTime(),
  );
}

/** Write one segment per route, then commit everything atomically; returns segments written. */
async function writeAndCommit(
  deps: CrawlDeps,
  now: Date,
  erasureMark: number,
  collected: BatchCollection,
): Promise<number> {
  const byRoute = Map.groupBy(
    collected.stored,
    (entry) => entry.record.platform,
  );
  const segments: CommitInput["segments"] = [];
  for (const [route, entries] of byRoute) {
    const segment = encodeSegment({
      route: route.toLowerCase(),
      dt: utcDayKey(now),
      records: entries.map((entry) => entry.record),
    });
    await deps.objects.putSegment(segment);
    segments.push({ segment, matches: entries.map((entry) => entry.row) });
  }
  try {
    await deps.store.commit({
      now,
      erasureMark,
      segments,
      visits: collected.visits,
      children: collected.children.filter(
        (child) => child.depth <= CRAWL_MAX_DEPTH,
      ),
    });
  } catch (error) {
    if (error instanceof CrawlErasureFenceError) {
      // The objects are already in S3 but no row names them; the erasure
      // sweep deletes them, since they may hold the newly erased player.
      await deps.store.queueObjectDeletions(
        segments.map(({ segment }) => segment.objectKey),
      );
    }
    throw error;
  }
  for (const { segment } of segments) {
    try {
      await deps.lakeInbox(segment);
    } catch (error) {
      logger.warn(
        `Crawl segment ${segment.sha256} is committed but not in the lake inbox; the nightly rebuild will fold it`,
        { error },
      );
    }
  }
  return segments.length;
}

function recordMatchMetrics(stored: readonly StoredMatch[]): void {
  for (const { row } of stored) {
    crawlMatchesCrawledTotal.inc({
      timeline: row.timelineSampled ? "sampled" : "none",
    });
  }
}

async function recordStorageMetrics(deps: CrawlDeps, now: Date): Promise<void> {
  const [frontier, committedBytes] = await Promise.all([
    deps.store.frontierStatsByDepth(now),
    deps.store.committedSegmentBytes(),
  ]);
  crawlCommittedRawBytes.set(committedBytes);
  const stats = new Map(frontier.map((row) => [row.depth, row]));
  for (let depth = 0; depth <= CRAWL_MAX_DEPTH; depth += 1) {
    const labels = { depth: depth.toString() };
    const row = stats.get(depth);
    const oldest = row?.oldestEligibleAt;
    crawlFrontierSize.set(labels, row?.total ?? 0);
    crawlEligibleFrontier.set(labels, row?.eligible ?? 0);
    crawlOldestEligibleAge.set(
      labels,
      oldest == null ? 0 : (now.getTime() - oldest.getTime()) / 1000,
    );
  }
}
