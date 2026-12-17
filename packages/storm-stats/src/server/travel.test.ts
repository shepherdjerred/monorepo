import { describe, expect, test } from "vitest";
import {
  IngestBatchSchema,
  type IngestBatch,
  type IngestEvent,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  PROTECTION_DENIALS_API_PATH,
  STAFF_UNEXPECTED_WORLD_CHANGES_API_PATH,
  WORLD_CHANGES_API_PATH,
} from "@shepherdjerred/storm-stats/shared/routes.ts";
import {
  ProtectionDenialsEventSchema,
  ProtectionDenialsResponseSchema,
  StaffUnexpectedWorldChangesResponseSchema,
  WorldChangeEventSchema,
  WorldChangesResponseSchema,
  type ProtectionDenialsEvent,
  type WorldChangeEvent,
} from "@shepherdjerred/storm-stats/shared/travel-contract.ts";
import { createPublicApp, createStaffApp } from "./app.ts";
import { StormStatsStore } from "./store.ts";
import {
  createTestSkinTextures,
  openSeededTestApps,
  requestJson,
} from "./test-harness.ts";

const NOW = new Date("2026-12-10T20:00:00.000Z");
const PLAYER_A = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a01";
const PLAYER_B = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b02";

function eventId(n: number): string {
  return `7e7e7e7e-7e7e-4e7e-8e7e-${String(n).padStart(12, "0")}`;
}

function worldChange(
  n: number,
  overrides: Partial<WorldChangeEvent> = {},
): WorldChangeEvent {
  return {
    type: "world_change",
    eventId: eventId(n),
    occurredAt: "2026-12-10T18:00:00.000Z",
    playerUuid: PLAYER_A,
    playerName: "Traveler",
    fromWorld: "frontier",
    toWorld: "world_nether",
    cause: "nether_portal",
    route: null,
    netherOrigin: "frontier",
    unexpected: false,
    anomaly: null,
    ...overrides,
  };
}

function denials(
  n: number,
  occurredAt: string,
  rows: ProtectionDenialsEvent["denials"],
): ProtectionDenialsEvent {
  return {
    type: "protection_denials",
    eventId: eventId(n),
    occurredAt,
    windowStart: new Date(Date.parse(occurredAt) - 300_000).toISOString(),
    denials: rows,
  };
}

function batchOf(events: IngestEvent[], seq = 1): IngestBatch {
  return {
    schemaVersion: 3,
    batchId: `ba7c0000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    serverName: "The Storm",
    sentAt: NOW.toISOString(),
    events,
    playerSnapshots: [],
    serverSnapshot: null,
    domainSnapshots: null,
  };
}

const FIXTURE_EVENTS: IngestEvent[] = [
  worldChange(1),
  worldChange(2, { playerUuid: PLAYER_B, playerName: "Wanderer" }),
  worldChange(3, {
    fromWorld: "world",
    toWorld: "frontier",
    cause: "command",
    route: "spawn",
    netherOrigin: null,
  }),
  worldChange(4, {
    occurredAt: "2026-12-10T19:30:00.000Z",
    fromWorld: "world_nether",
    toWorld: "map2",
    unexpected: true,
    anomaly: "nether_origin_mismatch",
  }),
  // Three days ago: inside 7d, outside 24h.
  worldChange(5, {
    occurredAt: "2026-12-07T18:00:00.000Z",
    playerUuid: PLAYER_B,
    playerName: "Wanderer",
    fromWorld: "frontier",
    toWorld: "skylands",
    cause: "ender_pearl",
    netherOrigin: null,
    unexpected: true,
    anomaly: "unsanctioned_entry",
  }),
  denials(6, "2026-12-10T18:05:00.000Z", [
    { action: "break", reason: "claim", land: "town", count: 4 },
    {
      action: "attack_player",
      reason: "pvp_off_here",
      land: "region",
      count: 2,
    },
  ]),
  denials(7, "2026-12-07T12:05:00.000Z", [
    { action: "break", reason: "claim", land: "town", count: 3 },
  ]),
];

function openApps(store: StormStatsStore) {
  const deps = {
    store,
    skinTextures: createTestSkinTextures(store),
    publicEnabled: () => Promise.resolve(true),
    now: () => NOW,
  };
  return { publicApp: createPublicApp(deps), staffApp: createStaffApp(deps) };
}

describe("travel ingest schemas", () => {
  test("accepts contract-shaped world changes and denial windows", () => {
    for (const event of FIXTURE_EVENTS) {
      expect(IngestBatchSchema.safeParse(batchOf([event])).success).toBe(true);
    }
  });

  test("rejects unexpected without an anomaly and an anomaly without unexpected", () => {
    expect(
      WorldChangeEventSchema.safeParse(worldChange(1, { unexpected: true }))
        .success,
    ).toBe(false);
    expect(
      WorldChangeEventSchema.safeParse(
        worldChange(1, { anomaly: "nether_origin_missing" }),
      ).success,
    ).toBe(false);
    expect(
      WorldChangeEventSchema.safeParse({ ...worldChange(1), route: "staff" })
        .success,
    ).toBe(false);
  });

  test("bounds denial rows: non-empty, unique, positive, at most 256", () => {
    const row = {
      action: "build",
      reason: "claim",
      land: "town",
      count: 1,
    } as const;
    const at = NOW.toISOString();
    expect(
      ProtectionDenialsEventSchema.safeParse(denials(1, at, [])).success,
    ).toBe(false);
    expect(
      ProtectionDenialsEventSchema.safeParse(denials(1, at, [row, row]))
        .success,
    ).toBe(false);
    expect(
      ProtectionDenialsEventSchema.safeParse(
        denials(1, at, [{ ...row, count: 0 }]),
      ).success,
    ).toBe(false);
    const tooMany = Array.from({ length: 257 }, (_, i) => ({
      ...row,
      count: i + 1,
    }));
    expect(
      ProtectionDenialsEventSchema.safeParse(denials(1, at, tooMany)).success,
    ).toBe(false);
  });
});

describe("travel ingest and read API", () => {
  test("replayed batches never double count", async () => {
    const store = StormStatsStore.open(":memory:");
    try {
      const first = store.ingestBatch(batchOf(FIXTURE_EVENTS, 1));
      expect(first.acceptedEvents).toBe(FIXTURE_EVENTS.length);
      const replay = store.ingestBatch(batchOf(FIXTURE_EVENTS, 2));
      expect(replay.acceptedEvents).toBe(0);
      expect(replay.duplicateEvents).toBe(FIXTURE_EVENTS.length);

      const { publicApp } = openApps(store);
      const changes = WorldChangesResponseSchema.parse(
        await requestJson(publicApp, `${WORLD_CHANGES_API_PATH}?window=7d`),
      );
      expect(changes.totalChanges).toBe(5);
      const protection = ProtectionDenialsResponseSchema.parse(
        await requestJson(
          publicApp,
          `${PROTECTION_DENIALS_API_PATH}?window=7d`,
        ),
      );
      expect(protection.totalDenials).toBe(9);
    } finally {
      store.close();
    }
  });

  test("public world-change aggregates honour the window and expose no identities", async () => {
    const store = StormStatsStore.open(":memory:");
    try {
      store.ingestBatch(batchOf(FIXTURE_EVENTS));
      const { publicApp } = openApps(store);

      const response = await publicApp.request(
        `${WORLD_CHANGES_API_PATH}?window=24h`,
      );
      const text = await response.text();
      expect(text).not.toContain(PLAYER_A);
      expect(text).not.toContain("Traveler");
      const day = WorldChangesResponseSchema.parse(JSON.parse(text));
      expect(day.window).toBe("24h");
      expect(day.totalChanges).toBe(4);
      expect(day.unexpectedChanges).toBe(1);
      expect(day.uniquePlayers).toBe(2);
      expect(day.routes[0]).toEqual({
        fromWorld: "frontier",
        toWorld: "world_nether",
        cause: "nether_portal",
        route: null,
        changes: 2,
        unexpected: 0,
      });
      expect(day.anomalies).toEqual([
        { anomaly: "nether_origin_mismatch", count: 1 },
        { anomaly: "nether_origin_missing", count: 0 },
        { anomaly: "unsanctioned_entry", count: 0 },
      ]);
      expect(day.daily.reduce((sum, p) => sum + p.changes, 0)).toBe(4);

      const week = WorldChangesResponseSchema.parse(
        await requestJson(publicApp, WORLD_CHANGES_API_PATH),
      );
      expect(week.window).toBe("7d");
      expect(week.totalChanges).toBe(5);
      expect(week.unexpectedChanges).toBe(2);
      expect(week.daily).toHaveLength(8);
      expect(week.daily.find((p) => p.day === "2026-12-07")).toEqual({
        day: "2026-12-07",
        changes: 1,
        unexpected: 1,
      });
    } finally {
      store.close();
    }
  });

  test("protection aggregates sum counts by action, reason, land and day", async () => {
    const store = StormStatsStore.open(":memory:");
    try {
      store.ingestBatch(batchOf(FIXTURE_EVENTS));
      const { publicApp } = openApps(store);
      const week = ProtectionDenialsResponseSchema.parse(
        await requestJson(
          publicApp,
          `${PROTECTION_DENIALS_API_PATH}?window=7d`,
        ),
      );
      expect(week.totalDenials).toBe(9);
      expect(week.byAction).toEqual([
        { action: "break", count: 7 },
        { action: "attack_player", count: 2 },
      ]);
      expect(week.byReason).toEqual([
        { reason: "claim", count: 7 },
        { reason: "pvp_off_here", count: 2 },
      ]);
      expect(week.byLand).toEqual([
        { land: "town", count: 7 },
        { land: "region", count: 2 },
      ]);
      expect(week.breakdown[0]).toEqual({
        action: "break",
        reason: "claim",
        land: "town",
        count: 7,
      });
      expect(week.daily.reduce((sum, p) => sum + p.denials, 0)).toBe(9);

      const day = ProtectionDenialsResponseSchema.parse(
        await requestJson(
          publicApp,
          `${PROTECTION_DENIALS_API_PATH}?window=24h`,
        ),
      );
      expect(day.totalDenials).toBe(6);
    } finally {
      store.close();
    }
  });

  test("unexpected world changes with players are staff-only", async () => {
    const store = StormStatsStore.open(":memory:");
    try {
      store.ingestBatch(batchOf(FIXTURE_EVENTS));
      const { publicApp, staffApp } = openApps(store);

      const publicResponse = await publicApp.request(
        STAFF_UNEXPECTED_WORLD_CHANGES_API_PATH,
      );
      expect(publicResponse.status).toBe(404);

      const staffResponse = await staffApp.request(
        `${STAFF_UNEXPECTED_WORLD_CHANGES_API_PATH}?window=30d`,
      );
      expect(staffResponse.status).toBe(200);
      expect(staffResponse.headers.get("cache-control")).toBe("no-store");
      const list = StaffUnexpectedWorldChangesResponseSchema.parse(
        await staffResponse.json(),
      );
      expect(list.total).toBe(2);
      expect(list.items.map((item) => [item.playerName, item.anomaly])).toEqual(
        [
          ["Traveler", "nether_origin_mismatch"],
          ["Wanderer", "unsanctioned_entry"],
        ],
      );
      expect(list.items[0]).toMatchObject({
        fromWorld: "world_nether",
        toWorld: "map2",
        cause: "nether_portal",
        netherOrigin: "frontier",
        skinHash: null,
      });
    } finally {
      store.close();
    }
  });

  test("demo seed covers world travel and protection refusals", async () => {
    const { store, publicApp, staffApp } = openSeededTestApps(NOW);
    try {
      const changes = WorldChangesResponseSchema.parse(
        await requestJson(publicApp, `${WORLD_CHANGES_API_PATH}?window=30d`),
      );
      expect(changes.totalChanges).toBeGreaterThan(300);
      expect(changes.unexpectedChanges).toBeGreaterThan(0);
      expect(changes.daily).toHaveLength(31);
      const protection = ProtectionDenialsResponseSchema.parse(
        await requestJson(
          publicApp,
          `${PROTECTION_DENIALS_API_PATH}?window=30d`,
        ),
      );
      expect(protection.totalDenials).toBeGreaterThan(0);
      StaffUnexpectedWorldChangesResponseSchema.parse(
        await requestJson(
          staffApp,
          `${STAFF_UNEXPECTED_WORLD_CHANGES_API_PATH}?window=30d`,
        ),
      );
    } finally {
      store.close();
    }
  });
});
