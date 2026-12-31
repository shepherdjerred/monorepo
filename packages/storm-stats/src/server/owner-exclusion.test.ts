import { expect, test } from "vitest";
import {
  INGEST_CONTRACT,
  PlayersDirectoryResponseSchema,
  ServerOverviewResponseSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { OnlineActivityResponseSchema } from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import type {
  IngestEvent,
  ServerSnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { createPublicApp, createStaffApp } from "./app.ts";
import { ANALYTICS_EXCLUDED_UUIDS, OWNER_PLAYER_UUID } from "./hygiene.ts";
import { StormStatsStore } from "./store.ts";
import { createTestSkinTextures, requestJson } from "./test-harness.ts";

const FIXED_NOW = new Date("2026-11-22T20:00:00Z");
const HUMAN_UUID = "22222222-2222-4111-8111-222222222222";
const STARTED = "2026-11-22T18:00:00Z";

test("the game leaves out the same accounts where it sends only a total", () => {
  expect(INGEST_CONTRACT.excludedPlayers).toEqual(ANALYTICS_EXCLUDED_UUIDS);
});

function sessionEvents(input: {
  readonly eventPrefix: string;
  readonly sessionId: string;
  readonly playerUuid: string;
  readonly playerName: string;
  readonly connectedMs: number;
}): IngestEvent[] {
  const { eventPrefix, sessionId, playerUuid, playerName, connectedMs } = input;
  return [
    {
      type: "session_started",
      eventId: `${eventPrefix}000000000001`,
      occurredAt: STARTED,
      sessionId,
      playerUuid,
      playerName,
      firstSeenAt: STARTED,
      platform: "java",
      clientVersion: "26.3",
      clientBrand: "vanilla",
      joinAddress: "ts-mc.net",
      countryCode: "US",
      countryName: "United States",
    },
    {
      type: "session_interval",
      eventId: `${eventPrefix}000000000002`,
      occurredAt: STARTED,
      intervalEnd: "2026-11-22T18:30:00Z",
      sessionId,
      playerUuid,
      playerName,
      world: "world",
      mode: "survival",
      connectedMs,
      activeMs: connectedMs,
      pingMs: 30,
    },
    {
      type: "session_ended",
      eventId: `${eventPrefix}000000000003`,
      occurredAt: "2026-11-22T19:00:00Z",
      sessionId,
      playerUuid,
      playerName,
      startedAt: STARTED,
      connectedMs,
      activeMs: connectedMs,
      endReason: "disconnect",
      pingMinMs: 20,
      pingAvgMs: 30,
      pingMaxMs: 40,
    },
  ];
}

function serverSnapshot(): ServerSnapshot {
  return {
    capturedAt: "2026-11-22T19:59:00Z",
    onlinePlayers: [
      {
        uuid: HUMAN_UUID,
        name: "RealPlayer",
        mode: "survival",
        world: "world",
        afk: false,
        pingMs: 30,
        sessionStartedAt: STARTED,
      },
      {
        uuid: OWNER_PLAYER_UUID,
        name: "XiguaJerred",
        mode: "survival",
        world: "world",
        afk: false,
        pingMs: 32,
        sessionStartedAt: STARTED,
      },
    ],
    maxPlayers: 20,
    townsCount: 0,
    towns: [],
    health: null,
    economy: null,
  };
}

test("shared analytics exclusion: owner (real + virtual presence UUID) leaves growth, playtime, presence, and public directory counts but stays inspectable", async () => {
  const store = StormStatsStore.open(":memory:");
  try {
    store.ingestBatch({
      schemaVersion: 3,
      batchId: "99999999-9999-4000-8000-000000000001",
      serverName: "The Storm",
      sentAt: "2026-11-22T19:59:00Z",
      events: [
        ...sessionEvents({
          eventPrefix: "aaaaaaaa-aaaa-4000-8000-",
          sessionId: "33333333-3333-4000-8000-000000000001",
          playerUuid: HUMAN_UUID,
          playerName: "RealPlayer",
          connectedMs: 1_800_000,
        }),
        ...sessionEvents({
          eventPrefix: "bbbbbbbb-bbbb-4000-8000-",
          sessionId: "33333333-3333-4000-8000-000000000002",
          playerUuid: OWNER_PLAYER_UUID,
          playerName: "XiguaJerred",
          connectedMs: 36_000_000,
        }),
      ],
      playerSnapshots: [],
      serverSnapshot: serverSnapshot(),
      domainSnapshots: null,
    });

    expect(store.playerCount()).toBe(1);
    expect(store.onlineCount(FIXED_NOW)).toBe(1);

    const appOptions = {
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: async () => true,
      now: () => FIXED_NOW,
    };
    const publicApp = createPublicApp(appOptions);
    const staffApp = createStaffApp(appOptions);

    const overview = ServerOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/overview"),
    );
    expect(overview.kpis.totalPlayers).toBe(1);
    expect(overview.kpis.newPlayers24h).toBe(1);
    expect(overview.kpis.uniquePlayers24h).toBe(1);
    // Human played 0.5h; the owner's 10h must not appear in playtime.
    expect(overview.kpis.totalConnectedHours).toBe(0.5);
    expect(overview.onlineNow).toBe(1);
    expect(overview.onlinePlayers.map((p) => p.name)).toEqual(["RealPlayer"]);
    expect(overview.recentSessions.map((s) => s.playerName)).toEqual([
      "RealPlayer",
    ]);
    expect(overview.playerbaseGroups.total).toBe(1);
    const today = overview.dailyActivity30d.at(-1);
    expect(today?.uniquePlayers).toBe(1);
    expect(today?.newPlayers).toBe(1);

    const activity = OnlineActivityResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/trends"),
    );
    expect(activity.firstSessionEngagement.completedFirstSessions).toBe(1);
    expect(
      activity.retentionCohorts.reduce((sum, c) => sum + c.newPlayers, 0),
    ).toBe(1);
    expect(
      activity.punchcard.reduce((sum, c) => sum + c.uniquePlayers, 0),
    ).toBeGreaterThan(0);
    const journeyAll = activity.newPlayerJourney.windows.find(
      (w) => w.window === "all",
    );
    expect(journeyAll?.cohortSize).toBe(1);

    const publicPlayers = PlayersDirectoryResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/players"),
    );
    expect(publicPlayers.total).toBe(1);
    expect(publicPlayers.items.map((p) => p.name)).toEqual(["RealPlayer"]);

    const staffPlayers = PlayersDirectoryResponseSchema.parse(
      await requestJson(staffApp, "/api/v1/players"),
    );
    expect(staffPlayers.total).toBe(2);

    // Direct profile lookup stays available (staff inspectability precedent).
    expect(store.getPlayerProfile(OWNER_PLAYER_UUID, FIXED_NOW)).not.toBeNull();
    expect(store.getPlayerProfile("xiguajerred", FIXED_NOW)).not.toBeNull();
  } finally {
    store.close();
  }
});
