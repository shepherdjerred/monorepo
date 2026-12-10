import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  OnlineActivityResponseSchema,
  type NewPlayerJourneyWindow,
} from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import type { PlayerResources } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  IngestBatchSchema,
  PlayerGameplaySnapshotSchema,
  type IngestBatch,
  type PlayerGameplaySnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { seedDemoData } from "@shepherdjerred/storm-stats/seed-demo.ts";
import { MONITOR_BOT_UUIDS } from "./hygiene.ts";
import { ingestBatchInTransaction } from "./ingest/batch.ts";
import { buildNewPlayerJourney } from "./queries/new-player-journey.ts";
import { initializeSchema } from "./schema.ts";
import { StormStatsStore } from "./store.ts";

const TODAY_PACIFIC = "2026-11-22";
const NOW_ISO = "2026-11-22T20:00:00.000Z";

let seq = 0;
function nextUuid(prefix: string): string {
  seq += 1;
  return `${prefix}-0000-4000-8000-${String(seq).padStart(12, "0")}`;
}

const ZERO_RESOURCES: PlayerResources = {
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

const ZERO_VANILLA = {
  blocksMined: 0,
  oresMined: 0,
  blocksPlaced: 0,
  itemsCrafted: 0,
  distanceWalkCm: 0,
  distanceSprintCm: 0,
  distanceBoatCm: 0,
  distanceElytraCm: 0,
  distanceHorseCm: 0,
  damageDealt: 0,
  damageTaken: 0,
  damageBlocked: 0,
  timeSinceDeathTicks: 0,
  mobKillsVanilla: 0,
  bossesSlain: {},
  raidsWon: 0,
  fishCaught: 0,
  animalsBred: 0,
  villagerTrades: 0,
  chestsOpened: 0,
  playTicks: 0,
};

const ZERO_EXTRAS = {
  homesCount: 0,
  gravesCreated: 0,
  gravesRecovered: 0,
  gravesExpired: 0,
  depositBanksCount: 0,
  chestShopsOwned: 0,
  marketParcelsOwned: 0,
  stargateCount: 0,
};

function baseSnapshot(
  playerUuid: string,
  capturedAt: string,
): PlayerGameplaySnapshot {
  return {
    playerUuid,
    playerName: `P${playerUuid.slice(-4)}`,
    capturedAt,
    nickname: null,
    primaryGroup: "default",
    crystals: 0,
    rwfCredits: 0,
    townName: null,
    townKind: null,
    townRole: null,
    townClaims: 0,
    powerLevel: 0,
    topSkill: null,
    topSkillLevel: 0,
    skills: {},
    tracks: null,
    questsCompleted: null,
    arenaBestWaves: {},
    rwfMatches: 0,
    rwfWins: 0,
    rwfLosses: 0,
    rwfKills: 0,
    rwfDeaths: 0,
    progression: null,
    rwfDetail: null,
    arenaDetail: null,
    vanillaStats: null,
    worldExtras: null,
  };
}

function sessionStarted(playerUuid: string, firstSeenAt: string) {
  return {
    type: "session_started" as const,
    eventId: nextUuid("e0e0e0e0"),
    occurredAt: firstSeenAt,
    sessionId: nextUuid("5e5e5e5e"),
    playerUuid,
    playerName: `P${playerUuid.slice(-4)}`,
    firstSeenAt,
    platform: "java" as const,
    clientVersion: "26.3",
    clientBrand: null,
    joinAddress: "ts-mc.net",
    countryCode: null,
    countryName: null,
  };
}

function batch(
  events: IngestBatch["events"],
  playerSnapshots: PlayerGameplaySnapshot[],
): IngestBatch {
  return {
    schemaVersion: 3,
    batchId: nextUuid("ba7cba7c"),
    serverName: "The Storm",
    sentAt: NOW_ISO,
    events,
    playerSnapshots,
    serverSnapshot: null,
    domainSnapshots: null,
  };
}

function stepOf(window: NewPlayerJourneyWindow | undefined, key: string) {
  const step = window?.steps.find((entry) => entry.key === key);
  expect(step).toBeDefined();
  return step;
}

describe("player snapshot journey fields", () => {
  test("accepts snapshots with, without, and with null resources/journey", () => {
    const snap = baseSnapshot(nextUuid("aaaaaaaa"), NOW_ISO);
    expect(PlayerGameplaySnapshotSchema.safeParse(snap).success).toBe(true);
    expect(
      PlayerGameplaySnapshotSchema.safeParse({
        ...snap,
        resources: null,
        journey: null,
      }).success,
    ).toBe(true);
    const full = PlayerGameplaySnapshotSchema.parse({
      ...snap,
      resources: { ...ZERO_RESOURCES, logs: 4 },
      journey: { leftSpawnAt: "2026-11-22T12:00:00-08:00" },
    });
    expect(full.resources?.logs).toBe(4);
    expect(full.journey?.leftSpawnAt).toBe("2026-11-22T20:00:00.000Z");
  });

  test("rejects malformed resources and journey objects", () => {
    const snap = baseSnapshot(nextUuid("aaaaaaaa"), NOW_ISO);
    const bad: unknown[] = [
      { ...snap, resources: { ...ZERO_RESOURCES, diamonds: -1 } },
      { ...snap, resources: { ...ZERO_RESOURCES, coal: 1.5 } },
      { ...snap, resources: { logs: 3 } },
      { ...snap, resources: { ...ZERO_RESOURCES, emeralds: 2 } },
      { ...snap, journey: {} },
      { ...snap, journey: { leftSpawnAt: "yesterday" } },
      { ...snap, journey: { leftSpawnAt: null, extra: true } },
    ];
    for (const payload of bad) {
      expect(PlayerGameplaySnapshotSchema.safeParse(payload).success).toBe(
        false,
      );
    }
    // A whole batch from an older plugin build (keys absent) still validates.
    expect(IngestBatchSchema.safeParse(batch([], [snap])).success).toBe(true);
  });
});

describe("journey storage", () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(":memory:");
    initializeSchema(db);
  });

  afterEach(() => {
    db.close(false);
  });

  function journeyRow(playerUuid: string) {
    return db
      .query<{ tracked_since: string; left_spawn_at: string | null }, [string]>(
        "SELECT tracked_since, left_spawn_at FROM player_journey WHERE player_uuid = ?",
      )
      .get(playerUuid);
  }

  test("tracked_since and left_spawn_at only move earlier, in any arrival order", () => {
    const uuid = nextUuid("bbbbbbbb");
    ingestBatchInTransaction(
      db,
      batch(
        [sessionStarted(uuid, "2026-11-01T10:00:00.000Z")],
        [
          {
            ...baseSnapshot(uuid, "2026-11-10T00:00:00.000Z"),
            journey: { leftSpawnAt: null },
          },
        ],
      ),
    );
    expect(journeyRow(uuid)).toEqual({
      tracked_since: "2026-11-10T00:00:00.000Z",
      left_spawn_at: null,
    });

    ingestBatchInTransaction(
      db,
      batch(
        [],
        [
          {
            ...baseSnapshot(uuid, "2026-11-12T00:00:00.000Z"),
            journey: { leftSpawnAt: "2026-11-11T09:00:00.000Z" },
          },
        ],
      ),
    );
    expect(journeyRow(uuid)).toEqual({
      tracked_since: "2026-11-10T00:00:00.000Z",
      left_spawn_at: "2026-11-11T09:00:00.000Z",
    });

    // Newer snapshot with null departure or a later departure never moves it.
    ingestBatchInTransaction(
      db,
      batch(
        [],
        [
          {
            ...baseSnapshot(uuid, "2026-11-14T00:00:00.000Z"),
            journey: { leftSpawnAt: null },
          },
        ],
      ),
    );
    ingestBatchInTransaction(
      db,
      batch(
        [],
        [
          {
            ...baseSnapshot(uuid, "2026-11-15T00:00:00.000Z"),
            journey: { leftSpawnAt: "2026-11-14T00:00:00.000Z" },
          },
        ],
      ),
    );
    // Absent keys (older plugin build) leave the journey untouched.
    ingestBatchInTransaction(
      db,
      batch([], [baseSnapshot(uuid, "2026-11-16T00:00:00.000Z")]),
    );
    expect(journeyRow(uuid)).toEqual({
      tracked_since: "2026-11-10T00:00:00.000Z",
      left_spawn_at: "2026-11-11T09:00:00.000Z",
    });

    // An out-of-order older snapshot still lowers both timestamps.
    ingestBatchInTransaction(
      db,
      batch(
        [],
        [
          {
            ...baseSnapshot(uuid, "2026-11-05T00:00:00.000Z"),
            journey: { leftSpawnAt: "2026-11-04T00:00:00.000Z" },
          },
        ],
      ),
    );
    expect(journeyRow(uuid)).toEqual({
      tracked_since: "2026-11-05T00:00:00.000Z",
      left_spawn_at: "2026-11-04T00:00:00.000Z",
    });
  });

  test("stores the latest resources row and ignores stale or absent ones", () => {
    const uuid = nextUuid("cccccccc");
    ingestBatchInTransaction(
      db,
      batch(
        [sessionStarted(uuid, "2026-11-01T10:00:00.000Z")],
        [
          {
            ...baseSnapshot(uuid, "2026-11-10T00:00:00.000Z"),
            resources: { ...ZERO_RESOURCES, logs: 10 },
          },
        ],
      ),
    );
    ingestBatchInTransaction(
      db,
      batch(
        [],
        [
          {
            ...baseSnapshot(uuid, "2026-11-09T00:00:00.000Z"),
            resources: { ...ZERO_RESOURCES, logs: 3 },
          },
        ],
      ),
    );
    ingestBatchInTransaction(
      db,
      batch([], [baseSnapshot(uuid, "2026-11-11T00:00:00.000Z")]),
    );
    const row = db
      .query<{ logs: number; captured_at: string }, [string]>(
        "SELECT logs, captured_at FROM player_resources WHERE player_uuid = ?",
      )
      .get(uuid);
    expect(row).toEqual({ logs: 10, captured_at: "2026-11-10T00:00:00.000Z" });
  });
});

describe("buildNewPlayerJourney", () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(":memory:");
    initializeSchema(db);
  });

  afterEach(() => {
    db.close(false);
  });

  test("builds 30d/90d/all windows with explicit eligibility and bot exclusion", () => {
    const recentTracked = nextUuid("dddddddd"); // left spawn, full stats
    const recentStayed = nextUuid("dddddddd"); // tracked, never left, no resources
    const olderUntracked = nextUuid("dddddddd"); // joined before tracking
    const ancient = nextUuid("dddddddd"); // only in all-time
    const bot = MONITOR_BOT_UUIDS[0] ?? "";

    ingestBatchInTransaction(
      db,
      batch(
        [
          sessionStarted(recentTracked, "2026-11-20T18:00:00.000Z"),
          sessionStarted(recentStayed, "2026-11-21T18:00:00.000Z"),
          sessionStarted(olderUntracked, "2026-09-10T18:00:00.000Z"),
          sessionStarted(ancient, "2025-01-10T18:00:00.000Z"),
          sessionStarted(bot, "2026-11-21T18:00:00.000Z"),
        ],
        [
          {
            ...baseSnapshot(recentTracked, "2026-11-21T00:00:00.000Z"),
            townName: "Altaria",
            townKind: "town",
            townRole: "member",
            vanillaStats: {
              ...ZERO_VANILLA,
              blocksMined: 100,
              blocksPlaced: 40,
            },
            worldExtras: { ...ZERO_EXTRAS, homesCount: 1 },
            resources: {
              ...ZERO_RESOURCES,
              food: 3,
              logs: 12,
              diamonds: 1,
              interactions: 30,
            },
            journey: { leftSpawnAt: "2026-11-20T19:00:00.000Z" },
          },
          {
            ...baseSnapshot(recentStayed, "2026-11-22T00:00:00.000Z"),
            vanillaStats: { ...ZERO_VANILLA, blocksMined: 2 },
            journey: { leftSpawnAt: null },
          },
          {
            ...baseSnapshot(olderUntracked, "2026-11-22T00:00:00.000Z"),
            vanillaStats: {
              ...ZERO_VANILLA,
              blocksMined: 500,
              blocksPlaced: 80,
            },
            resources: { ...ZERO_RESOURCES, logs: 50, interactions: 90 },
            journey: { leftSpawnAt: "2026-11-21T00:00:00.000Z" },
          },
          {
            ...baseSnapshot(bot, "2026-11-22T00:00:00.000Z"),
            vanillaStats: { ...ZERO_VANILLA, blocksMined: 9999 },
            journey: { leftSpawnAt: "2026-11-21T19:00:00.000Z" },
          },
        ],
      ),
    );

    const journey = buildNewPlayerJourney(db, TODAY_PACIFIC);
    // The bot's snapshot is not earlier than the humans', so the earliest
    // human tracking timestamp wins.
    expect(journey.journeyTrackedSince).toBe("2026-11-21T00:00:00.000Z");
    expect(journey.windows.map((w) => w.window)).toEqual(["30d", "90d", "all"]);

    const [last30, last90, allTime] = journey.windows;
    expect(last30?.sinceDay).toBe("2026-10-24");
    expect(last90?.sinceDay).toBe("2026-08-25");
    expect(allTime?.sinceDay).toBeNull();
    expect(last30?.cohortSize).toBe(2);
    expect(last90?.cohortSize).toBe(3);
    expect(allTime?.cohortSize).toBe(4);
    expect(last30?.steps.map((s) => s.key)).toEqual([
      "joined",
      "leftSpawn",
      "brokeBlock",
      "placedBlock",
      "food",
      "logs",
      "craftingTable",
      "cobblestone",
      "stonePickaxe",
      "coal",
      "iron",
      "ironSmelted",
      "ironPickaxe",
      "bedSlept",
      "diamonds",
      "setHome",
      "joinedTown",
    ]);

    // Only recentStayed was first seen after tracking began (11-21T00:00Z);
    // recentTracked joined 11-20 and is therefore not eligible.
    expect(stepOf(last30, "leftSpawn")).toMatchObject({
      basis: "journeyTracking",
      reached: 0,
      eligible: 1,
      percent: 0,
    });
    expect(stepOf(last30, "joined")).toMatchObject({ reached: 2, eligible: 2 });
    expect(stepOf(last30, "brokeBlock")).toMatchObject({
      reached: 2,
      eligible: 2,
      percent: 100,
    });
    expect(stepOf(last30, "placedBlock")).toMatchObject({
      reached: 1,
      eligible: 2,
      percent: 50,
    });
    expect(stepOf(last30, "diamonds")).toMatchObject({
      basis: "resources",
      reached: 1,
      eligible: 1,
    });
    expect(stepOf(last30, "setHome")).toMatchObject({
      reached: 1,
      eligible: 1,
    });
    expect(stepOf(last30, "joinedTown")).toMatchObject({
      reached: 1,
      eligible: 2,
      percent: 50,
    });
    expect(stepOf(allTime, "brokeBlock")).toMatchObject({
      reached: 3,
      eligible: 3,
    });
    expect(stepOf(allTime, "joinedTown")).toMatchObject({ eligible: 3 });

    expect(last30?.blocksMined).toEqual({ players: 2, median: 51, p75: 75.5 });
    expect(last90?.blocksMined).toEqual({ players: 3, median: 100, p75: 300 });
    expect(last90?.interactions).toEqual({ players: 2, median: 60, p75: 75 });
    expect(allTime?.blocksPlaced).toEqual({ players: 3, median: 40, p75: 60 });
  });

  test("reports zero leftSpawn eligibility when no snapshot ever carried a journey", () => {
    const uuid = nextUuid("eeeeeeee");
    ingestBatchInTransaction(
      db,
      batch(
        [sessionStarted(uuid, "2026-11-20T18:00:00.000Z")],
        [baseSnapshot(uuid, "2026-11-21T00:00:00.000Z")],
      ),
    );
    const journey = buildNewPlayerJourney(db, TODAY_PACIFIC);
    expect(journey.journeyTrackedSince).toBeNull();
    for (const window of journey.windows) {
      expect(window.cohortSize).toBe(1);
      expect(stepOf(window, "leftSpawn")).toMatchObject({
        reached: 0,
        eligible: 0,
        percent: 0,
      });
      expect(window.interactions).toEqual({ players: 0, median: 0, p75: 0 });
    }
  });
});

test("activity endpoint exposes the demo new-player journey", () => {
  const store = StormStatsStore.open(":memory:");
  try {
    const now = new Date(NOW_ISO);
    seedDemoData(store, now);
    const activity = OnlineActivityResponseSchema.parse(store.getActivity(now));
    const journey = activity.newPlayerJourney;
    expect(journey.journeyTrackedSince).toBe("2026-10-08T20:00:00.000Z");
    const allTime = journey.windows.find((w) => w.window === "all");
    expect(allTime?.cohortSize).toBe(28);
    const leftSpawn = stepOf(allTime, "leftSpawn");
    expect(leftSpawn?.eligible).toBeGreaterThan(0);
    expect(leftSpawn?.eligible).toBeLessThan(28);
    expect(stepOf(allTime, "food")?.eligible).toBeLessThan(28);
    expect(stepOf(allTime, "diamonds")?.percent).toBeLessThan(100);
  } finally {
    store.close();
  }
});
