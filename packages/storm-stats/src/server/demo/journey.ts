import type {
  PlayerJourney,
  PlayerResources,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type {
  IngestBatch,
  PlayerGameplaySnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { DAY_MS, HOUR_MS } from "@shepherdjerred/storm-stats/server/time.ts";
import { createDeterministicPrng } from "./prng.ts";

/** Demo Spawn Town departure tracking began this many days before "now". */
export const DEMO_JOURNEY_TRACKING_DAYS_AGO = 45;

/** Journey milestones in the order a typical new player reaches them. */
const RESOURCE_STAGES = [
  "food",
  "logs",
  "craftingTables",
  "cobblestone",
  "stonePickaxes",
  "coal",
  "iron",
  "ironSmelted",
  "ironPickaxes",
  "bedSleeps",
  "diamonds",
] as const satisfies readonly (keyof PlayerResources)[];

const RESOURCE_BASE: Readonly<
  Record<(typeof RESOURCE_STAGES)[number], number>
> = {
  food: 180,
  logs: 640,
  craftingTables: 6,
  cobblestone: 2400,
  stonePickaxes: 5,
  coal: 420,
  iron: 380,
  ironSmelted: 300,
  ironPickaxes: 4,
  bedSleeps: 40,
  diamonds: 36,
};

/** How far down the journey a demo player got; omitted players finished it. */
const STAGE_BY_INDEX: Readonly<Record<number, number>> = {
  28: 1,
  16: 3,
  18: 5,
  20: 7,
  19: 9,
  21: 10,
  22: 10,
  25: 10,
  26: 10,
};

/** Demo players whose plugin reported no vanilla resource stats file. */
const NO_RESOURCE_STATS = new Set([24, 27]);

/** Demo players that never left Spawn Town. */
const STAYED_IN_SPAWN = new Set([16, 28]);

export function buildDemoPlayerResources(
  index: number,
  mult: number,
): PlayerResources | null {
  if (NO_RESOURCE_STATS.has(index)) {
    return null;
  }
  const rand = createDeterministicPrng(9100 + index);
  const stage = STAGE_BY_INDEX[index] ?? RESOURCE_STAGES.length;
  const counts: Record<keyof PlayerResources, number> = {
    food: 0,
    logs: 0,
    craftingTables: 0,
    cobblestone: 0,
    stonePickaxes: 0,
    coal: 0,
    iron: 0,
    ironSmelted: 0,
    ironPickaxes: 0,
    diamonds: 0,
    bedSleeps: 0,
    interactions: 0,
  };
  for (const [position, key] of RESOURCE_STAGES.entries()) {
    if (position < stage) {
      const scale = stage < RESOURCE_STAGES.length ? 0.15 : mult;
      counts[key] = Math.max(
        1,
        Math.round(RESOURCE_BASE[key] * scale * (0.6 + rand() * 0.8)),
      );
    }
  }
  counts.interactions = Math.round((8 + rand() * 60) * stage * mult);
  return counts;
}

export function buildDemoPlayerJourney(
  index: number,
  firstSeenDaysAgo: number,
  nowMs: number,
): PlayerJourney {
  if (STAYED_IN_SPAWN.has(index)) {
    return { leftSpawnAt: null };
  }
  const trackingStartMs = nowMs - DEMO_JOURNEY_TRACKING_DAYS_AGO * DAY_MS;
  const firstSeenMs = nowMs - firstSeenDaysAgo * DAY_MS - 3 * HOUR_MS;
  const leftMs =
    Math.max(trackingStartMs, firstSeenMs) + (1 + (index % 5)) * HOUR_MS;
  return { leftSpawnAt: new Date(Math.min(leftMs, nowMs)).toISOString() };
}

/**
 * Replays the current snapshots as captured when demo journey tracking began,
 * with no departures yet. Ingested after the current batch, so it only lowers
 * `player_journey.tracked_since` (journey timestamps only move earlier).
 */
export function buildDemoJourneyTrackingBatch(
  snapshots: readonly PlayerGameplaySnapshot[],
  nowMs: number,
  batchId: string,
): IngestBatch {
  const capturedAt = new Date(
    nowMs - DEMO_JOURNEY_TRACKING_DAYS_AGO * DAY_MS,
  ).toISOString();
  return {
    schemaVersion: 3,
    batchId,
    serverName: "The Storm",
    sentAt: capturedAt,
    events: [],
    playerSnapshots: snapshots.map((snap) => ({
      ...snap,
      capturedAt,
      journey: { leftSpawnAt: null },
    })),
    serverSnapshot: null,
    domainSnapshots: null,
  };
}
