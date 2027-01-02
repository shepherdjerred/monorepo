import os from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import { IngestBatchAckSchema } from "@shepherdjerred/storm-stats/server/ingest/ack.ts";
import {
  INGEST_CONTRACT,
  PlayersDirectoryResponseSchema,
  STORM_SKILLS,
  ServerOverviewResponseSchema,
  ViewerInfoSchema,
  WORLD_BUCKETS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { OnlineActivityResponseSchema } from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import {
  PlayerGameplaySnapshotSchema,
  type IngestBatch,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  GameplayOverviewResponseSchema,
  PvpOverviewResponseSchema,
} from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import { PlayerProfileResponseSchema } from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  StaffBouncesResponseSchema,
  StaffNetworkResponseSchema,
  StaffPlayerOverlayResponseSchema,
  StaffQueryResponseSchema,
} from "@shepherdjerred/storm-stats/shared/staff-contract.ts";
import { UNKNOWN_PLAYER_NAME } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { seedDemoData } from "@shepherdjerred/storm-stats/seed-demo.ts";
import { createIngestApp, createPublicApp, createStaffApp } from "./app.ts";
import { StormStatsStore } from "./store.ts";
import {
  createTestSkinTextures,
  openSeededTestApps,
  requestJson,
} from "./test-harness.ts";

const FIXED_NOW = new Date("2026-11-22T20:00:00Z");
const TEST_TOKEN = "storm-stats-unit-test-bearer-token-0001";

test("reports unexpected request failures once while preserving the 500 response", async () => {
  const store = StormStatsStore.open(":memory:");
  const reported: Error[] = [];
  const error = new Error("failed configuration");
  try {
    const app = createPublicApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: () => Promise.reject(error),
      reportError: (failure) => reported.push(failure),
    });
    const response = await app.request("/api/v1/viewer");
    expect(response.status).toBe(500);
    expect(reported).toEqual([error]);
  } finally {
    store.close();
  }
});

test("shared Zod contract aligns field-for-field with contracts/ingest-v1.json", () => {
  expect(INGEST_CONTRACT.schemaVersion).toBe(3);
  expect([...WORLD_BUCKETS]).toEqual(INGEST_CONTRACT.worlds);
  expect(Object.keys(PlayerGameplaySnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.playerSnapshotFields,
  );
  expect(STORM_SKILLS).toHaveLength(20);
});

test("public v1 endpoints validate strictly against contract Zod schemas on seeded data", async () => {
  const store = StormStatsStore.open(":memory:");
  try {
    const seeded = seedDemoData(store, FIXED_NOW);
    expect(seeded.playersSeeded).toBe(28);
    expect(store.playerCount()).toBe(28);

    const publicApp = createPublicApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: async () => true,
      now: () => FIXED_NOW,
    });

    const pubViewer = ViewerInfoSchema.parse(
      await requestJson(publicApp, "/api/v1/viewer"),
    );
    expect(pubViewer.role).toBe("public");
    expect(pubViewer.publicEnabled).toBe(true);

    const overview = ServerOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/overview"),
    );
    expect(overview.serverName).toBe("The Storm");
    expect(overview.onlineNow).toBe(6);
    expect(overview.dailyActivity30d).toHaveLength(30);
    expect(overview.playerbaseGroups.total).toBe(28);
    expect(overview.playerbaseGroups.regular).toBeGreaterThan(0);
    expect(overview.playerbaseGroups.inactive).toBeGreaterThan(0);
    expect(overview.kpis.peakOnline30d).toBeGreaterThanOrEqual(6);
    expect(overview.worldBreakdown.some((w) => w.label === "Frontier")).toBe(
      true,
    );
    expect(
      overview.modeBreakdown.some((m) => m.label === "Search and Destroy"),
    ).toBe(true);

    const activity = OnlineActivityResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/trends"),
    );
    expect(activity.timeZone).toBe("America/Los_Angeles");
    expect(activity.dailySeries180d).toHaveLength(180);
    expect(activity.calendar730d).toHaveLength(730);
    expect(activity.punchcard).toHaveLength(168);
    expect(activity.retentionCohorts).toHaveLength(12);
    // Renamed away from the EasyPrivacy-blocked path; no alias remains.
    const legacyActivity = await publicApp.request("/api/v1/activity");
    expect(legacyActivity.status).toBe(404);
    expect(
      activity.firstSessionEngagement.completedFirstSessions,
    ).toBeGreaterThan(0);

    const pubPlayers = PlayersDirectoryResponseSchema.parse(
      await requestJson(
        publicApp,
        "/api/v1/players?sort=activityIndex&pageSize=28",
      ),
    );
    expect(pubPlayers.total).toBe(28);
    expect(pubPlayers.items).toHaveLength(28);
    expect(pubPlayers.items.some((r) => r.townKind === "camp")).toBe(true);
    for (const row of pubPlayers.items) {
      expect(row.staff).toBeUndefined();
    }

    const targetPlayer = pubPlayers.items[0];
    expect(targetPlayer).toBeDefined();
    const profileByUuid = PlayerProfileResponseSchema.parse(
      await requestJson(
        publicApp,
        `/api/v1/players/${targetPlayer?.uuid ?? ""}`,
      ),
    );
    expect(profileByUuid.calendar365d).toHaveLength(365);
    expect(profileByUuid.gameplay).not.toBeNull();
    expect(Object.keys(profileByUuid.gameplay?.skills ?? {})).toHaveLength(20);

    const profileByName = PlayerProfileResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/players/jerred"),
    );
    expect(profileByName.player.name).toBe("Jerred");
    expect(profileByName.player.online).toBe(true);
    expect(profileByName.gameplay?.townName).toBe("Altaria");
    expect(profileByName.gameplay?.townKind).toBe("town");
    expect(profileByName.gameplay?.townRole).toBe("owner");

    const missingProfile = await publicApp.request(
      "/api/v1/players/nonexistent_player_xyz",
    );
    expect(missingProfile.status).toBe(404);

    const pvp = PvpOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/pvp"),
    );
    expect(pvp.kpis.totalPvpKills).toBeGreaterThan(0);
    expect(pvp.kpis.totalMobKills).toBeGreaterThan(0);
    expect(pvp.topWarriors.length).toBeGreaterThan(0);

    const gameplay = GameplayOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/gameplay"),
    );
    expect(gameplay.economyTop.length).toBeGreaterThan(0);
    expect(gameplay.towns).toHaveLength(7);
    expect(gameplay.towns.some((t) => t.kind === "town")).toBe(true);
    expect(gameplay.towns.some((t) => t.kind === "camp")).toBe(true);
    expect(gameplay.towns.some((t) => t.kind === "heritage")).toBe(true);
    expect(gameplay.skillsTop.length).toBeGreaterThan(0);
    expect(gameplay.rwfTop.length).toBeGreaterThan(0);
    expect(gameplay.arenaTop.length).toBeGreaterThan(0);
    expect(gameplay.arenaTop.every((a) => a.arena === "colosseum")).toBe(true);
    expect(gameplay.questsTop.length).toBeGreaterThan(0);
  } finally {
    store.close();
  }
});

test("staff endpoints & publicEnabled gate validate cleanly against contract schemas", async () => {
  const { store, publicApp, staffApp, setPublicEnabled } =
    openSeededTestApps(FIXED_NOW);
  try {
    const staffViewer = ViewerInfoSchema.parse(
      await requestJson(staffApp, "/api/v1/viewer"),
    );
    expect(staffViewer.role).toBe("staff");

    const staffPlayers = PlayersDirectoryResponseSchema.parse(
      await requestJson(staffApp, "/api/v1/players?sort=crystals&pageSize=10"),
    );
    expect(staffPlayers.items).toHaveLength(10);
    for (const row of staffPlayers.items) {
      expect(row.staff).toBeDefined();
      expect(row.staff?.countryCode).toMatch(/^[A-Z]{2}$/u);
    }

    const staffNetwork = StaffNetworkResponseSchema.parse(
      await requestJson(staffApp, "/api/staff/network"),
    );
    expect(staffNetwork.countries.length).toBeGreaterThan(3);
    expect(
      staffNetwork.joinAddresses
        .map((j) => j.joinAddress)
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual(["mc.ts-mc.net", "ts-mc.net"]);

    const staffBounces = StaffBouncesResponseSchema.parse(
      await requestJson(staffApp, "/api/staff/bounces"),
    );
    expect(staffBounces.byCategory).toHaveLength(7);
    expect(staffBounces.recentBounces.length).toBeGreaterThan(0);

    const staffQuery = StaffQueryResponseSchema.parse(
      await requestJson(
        staffApp,
        "/api/staff/query?activityGroup=regular,active&country=US&minSessions=2",
      ),
    );
    expect(staffQuery.summary.matchedPlayers).toBeGreaterThan(0);
    expect(staffQuery.players.every((p) => p.staff?.countryCode === "US")).toBe(
      true,
    );

    const staffOverlay = StaffPlayerOverlayResponseSchema.parse(
      await requestJson(staffApp, "/api/staff/players/Jerred"),
    );
    expect(staffOverlay.name).toBe("Jerred");
    expect(staffOverlay.joinAddresses.length).toBeGreaterThan(0);
    expect(staffOverlay.geolocations.length).toBeGreaterThan(0);
    expect(staffOverlay.clientBrands.length).toBeGreaterThan(0);

    const staffRawRes = await staffApp.request("/api/staff/players/Jerred/raw");
    expect(staffRawRes.status).toBe(200);
    const staffRaw = await staffRawRes.json();
    expect(staffRaw.profile.player.name).toBe("Jerred");

    setPublicEnabled(false);
    const disabledViewerRes = await publicApp.request("/api/v1/viewer");
    expect(disabledViewerRes.status).toBe(200);
    const disabledViewerBody = await disabledViewerRes.json();
    expect(disabledViewerBody.publicEnabled).toBe(false);

    const disabledOverviewRes = await publicApp.request("/api/v1/overview");
    expect(disabledOverviewRes.status).toBe(503);
    expect(await disabledOverviewRes.json()).toEqual({
      error: "Public stats temporarily unavailable",
    });

    const staffOverviewWhenDisabled =
      await staffApp.request("/api/v1/overview");
    expect(staffOverviewWhenDisabled.status).toBe(200);
  } finally {
    store.close();
  }
});

test("ingest endpoint enforces auth, ingestEnabled flag, payload size limit, schema validation, and 100% event idempotency", async () => {
  const store = StormStatsStore.open(":memory:");
  try {
    let ingestEnabled = true;
    const ingestApp = createIngestApp({
      store,
      ingestToken: TEST_TOKEN,
      ingestEnabled: async () => ingestEnabled,
      staffRetentionMode: async () => "report",
      maxBodyBytes: 4096,
    });

    const playerUuid = "11111111-1111-4000-8000-000000000001";
    const sessionId = "22222222-2222-4000-8000-000000000001";
    const validBatch: IngestBatch = {
      schemaVersion: 3,
      batchId: "33333333-3333-4000-8000-000000000001",
      serverName: "The Storm",
      sentAt: "2026-11-22T19:05:00Z",
      events: [
        {
          type: "session_started",
          eventId: "44444444-4444-4000-8000-000000000001",
          occurredAt: "2026-11-22T18:00:00Z",
          sessionId,
          playerUuid,
          playerName: "TestPilot",
          firstSeenAt: "2026-11-22T18:00:00Z",
          platform: "java",
          clientVersion: "26.3",
          clientBrand: "fabric",
          joinAddress: "ts-mc.net",
          countryCode: "US",
          countryName: "United States",
        },
        {
          type: "session_interval",
          eventId: "44444444-4444-4000-8000-000000000002",
          occurredAt: "2026-11-22T18:00:00Z",
          intervalEnd: "2026-11-22T18:30:00Z",
          sessionId,
          playerUuid,
          playerName: "TestPilot",
          world: "frontier",
          mode: "survival",
          connectedMs: 1_800_000,
          activeMs: 1_500_000,
          pingMs: 28,
        },
        {
          type: "session_ended",
          eventId: "44444444-4444-4000-8000-000000000003",
          occurredAt: "2026-11-22T18:30:00Z",
          sessionId,
          playerUuid,
          playerName: "TestPilot",
          startedAt: "2026-11-22T18:00:00Z",
          connectedMs: 1_800_000,
          activeMs: 1_500_000,
          endReason: "disconnect",
          pingMinMs: 24,
          pingAvgMs: 28,
          pingMaxMs: 35,
        },
      ],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    };

    const postBatch = (body: string, token = TEST_TOKEN) =>
      ingestApp.request("/api/v1/ingest", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body,
      });

    const unauthRes = await postBatch("{}", "wrong-token");
    expect(unauthRes.status).toBe(401);

    ingestEnabled = false;
    const disabledRes = await postBatch(JSON.stringify(validBatch));
    expect(disabledRes.status).toBe(503);
    ingestEnabled = true;

    const hugeRes = await postBatch(JSON.stringify({ pad: "x".repeat(5000) }));
    expect(hugeRes.status).toBe(413);

    const brokenJsonRes = await postBatch("{broken-json");
    expect(brokenJsonRes.status).toBe(400);
    const logged: unknown[] = [];
    const warn = vi.spyOn(console, "warn").mockImplementation((line) => {
      logged.push(line);
    });
    const badSchemaRes = await postBatch(JSON.stringify({ schemaVersion: 1 }));
    expect(badSchemaRes.status).toBe(400);
    warn.mockRestore();
    const rejection = z
      .object({
        msg: z.literal("storm-stats ingest batch rejected"),
        issues: z.array(z.object({ path: z.string(), message: z.string() })),
      })
      .parse(JSON.parse(String(logged.at(-1))));
    expect(rejection.issues.map((i) => i.path)).toContain("schemaVersion");

    const firstRes = await postBatch(JSON.stringify(validBatch));
    expect(firstRes.status).toBe(200);
    const firstAck = IngestBatchAckSchema.parse(await firstRes.json());
    expect(firstAck).toEqual({
      acceptedEvents: 3,
      duplicateEvents: 0,
      updatedPlayers: 1,
      refusedSections: [],
    });

    const replayRes = await postBatch(JSON.stringify(validBatch));
    expect(replayRes.status).toBe(200);
    const replayAck = IngestBatchAckSchema.parse(await replayRes.json());
    expect(replayAck).toEqual({
      acceptedEvents: 0,
      duplicateEvents: 3,
      updatedPlayers: 0,
      refusedSections: [],
    });

    const profile = store.getPlayerProfile(playerUuid, FIXED_NOW);
    expect(profile?.player.connectedMs).toBe(1_800_000);
    expect(profile?.player.activeMs).toBe(1_500_000);
    expect(profile?.player.sessionsCount).toBe(1);
    expect(profile?.worldBreakdown[0]?.label).toBe("Frontier");
  } finally {
    store.close();
  }
});

function makeChronoSnapshot(
  playerUuid: string,
  overrides: Partial<IngestBatch["playerSnapshots"][number]>,
): IngestBatch["playerSnapshots"][number] {
  return {
    playerUuid,
    playerName: "Chrono",
    capturedAt: "2026-11-22T12:00:00Z",
    nickname: null,
    primaryGroup: "default",
    crystals: 500,
    rwfCredits: 120,
    townName: null,
    townKind: null,
    townRole: null,
    townClaims: 0,
    powerLevel: 10,
    topSkill: null,
    topSkillLevel: 0,
    skills: {},
    tracks: { mechanic: 4 },
    questsCompleted: 9,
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
    ...overrides,
  };
}

test("normalizes mixed-precision and offset timestamps and expires stale online rosters", () => {
  const store = StormStatsStore.open(":memory:");
  try {
    const playerUuid = "55555555-5555-4000-8000-000000000005";
    const sessionId = "66666666-6666-4000-8000-000000000006";

    store.ingestBatch({
      schemaVersion: 3,
      batchId: "77777777-7777-4000-8000-000000000001",
      serverName: "The Storm",
      sentAt: "2026-11-22T12:00:00Z",
      events: [
        {
          type: "session_started",
          eventId: "88888888-8888-4000-8000-000000000001",
          occurredAt: "2026-11-22T12:00:00Z",
          sessionId,
          playerUuid,
          playerName: "Chrono",
          firstSeenAt: "2026-11-22T12:00:00Z",
          platform: "java",
          clientVersion: "26.3",
          clientBrand: "vanilla",
          joinAddress: "ts-mc.net",
          countryCode: null,
          countryName: null,
        },
        {
          type: "combat_event",
          eventId: "88888888-8888-4000-8000-000000000002",
          occurredAt: "2026-11-22T14:00:00.500+02:00",
          sessionId,
          combatKind: "pve_kill",
          killerUuid: playerUuid,
          killerName: "Chrono",
          victimUuid: null,
          victimName: null,
          mobType: "Zombie",
          weapon: "Diamond Sword",
          world: "frontier",
          mobLevel: 24,
        },
      ],
      playerSnapshots: [makeChronoSnapshot(playerUuid, {})],
      serverSnapshot: {
        capturedAt: "2026-11-22T12:00:00Z",
        onlinePlayers: [
          {
            uuid: playerUuid,
            name: "Chrono",
            mode: "survival",
            world: "frontier",
            afk: false,
            pingMs: 32,
            sessionStartedAt: "2026-11-22T12:00:00Z",
          },
        ],
        maxPlayers: 64,
        townsCount: 0,
        towns: [],
        health: null,
        economy: null,
      },
      domainSnapshots: null,
    });

    // Sub-second snapshot 50ms after whole-second "12:00:00Z" must supersede 500 -> 950 crystals
    // while null unloaded tracks/questsCompleted preserve existing progression!
    store.ingestBatch({
      schemaVersion: 3,
      batchId: "77777777-7777-4000-8000-000000000002",
      serverName: "The Storm",
      sentAt: "2026-11-22T12:00:00.050Z",
      events: [],
      playerSnapshots: [
        makeChronoSnapshot(playerUuid, {
          capturedAt: "2026-11-22T12:00:00.050Z",
          nickname: "ChronoPrime",
          primaryGroup: "vip",
          crystals: 950,
          rwfCredits: 240,
          townName: "Chrono",
          townKind: "camp",
          townRole: "owner",
          townClaims: 6,
          powerLevel: 12,
          tracks: null,
          questsCompleted: null,
        }),
      ],
      serverSnapshot: null,
      domainSnapshots: null,
    });

    // Late arrival of an older periodic snapshot must not overwrite nickname, group, or crystals
    store.ingestBatch({
      schemaVersion: 3,
      batchId: "77777777-7777-4000-8000-000000000003",
      serverName: "The Storm",
      sentAt: "2026-11-22T12:00:00.090Z",
      events: [],
      playerSnapshots: [
        makeChronoSnapshot(playerUuid, {
          playerName: "ChronoOld",
          capturedAt: "2026-11-22T12:00:00.010Z",
          nickname: "StaleNick",
          crystals: 10,
          rwfCredits: 0,
          powerLevel: 1,
          tracks: {},
          questsCompleted: 0,
        }),
      ],
      serverSnapshot: null,
      domainSnapshots: null,
    });

    const freshNow = new Date("2026-11-22T12:03:00Z");
    const freshProfile = store.getPlayerProfile(playerUuid, freshNow);
    expect(freshProfile?.player.firstSeenAt).toBe("2026-11-22T12:00:00.000Z");
    expect(freshProfile?.player.lastSeenAt).toBe("2026-11-22T12:00:00.500Z");
    expect(freshProfile?.player.nickname).toBe("ChronoPrime");
    expect(freshProfile?.player.primaryGroup).toBe("vip");
    expect(freshProfile?.gameplay?.crystals).toBe(950);
    expect(freshProfile?.gameplay?.rwfCredits).toBe(240);
    expect(freshProfile?.gameplay?.townKind).toBe("camp");
    expect(freshProfile?.gameplay?.tracks).toEqual({ mechanic: 4 });
    expect(freshProfile?.gameplay?.questsCompleted).toBe(9);
    expect(freshProfile?.player.online).toBe(true);
    expect(store.getGameplayOverview(freshNow).towns).toEqual([]);
    expect(store.getGameplayOverview(freshNow).economyTop).toEqual([
      {
        uuid: playerUuid,
        name: "Chrono",
        skinHash: null,
        crystals: 950,
        townName: "Chrono",
        townKind: "camp",
      },
    ]);
    expect(store.getOverview(freshNow).onlineNow).toBe(1);
    expect(store.onlineCount(freshNow)).toBe(1);

    // Past 5-minute staleness threshold: saved roster expires cleanly
    const staleNow = new Date("2026-11-22T12:06:00Z");
    expect(store.getOverview(staleNow).onlineNow).toBe(0);
    expect(store.getOverview(staleNow).onlinePlayers).toEqual([]);
    expect(store.onlineCount(staleNow)).toBe(0);
    expect(store.getPlayerProfile(playerUuid, staleNow)?.player.online).toBe(
      false,
    );
  } finally {
    store.close();
  }
});

function snapshotBatch(
  batchId: string,
  snapshots: IngestBatch["playerSnapshots"],
): IngestBatch {
  return {
    schemaVersion: 3,
    batchId,
    serverName: "The Storm",
    sentAt: "2026-11-22T12:00:01Z",
    events: [],
    playerSnapshots: snapshots,
    serverSnapshot: null,
    domainSnapshots: null,
  };
}

test("snapshot-only players take first-seen from the server's first-join time", () => {
  const store = StormStatsStore.open(":memory:");
  try {
    const veteran = "55555555-5555-4000-8000-000000000011";
    const unknown = "55555555-5555-4000-8000-000000000012";

    store.ingestBatch(
      snapshotBatch("77777777-7777-4000-8000-000000000011", [
        makeChronoSnapshot(veteran, {
          playerName: "Veteran",
          firstPlayedAt: "2025-10-01T08:00:00Z",
        }),
        makeChronoSnapshot(unknown, {
          playerName: "Unknown",
          firstPlayedAt: null,
        }),
      ]),
    );
    // An out-of-order older snapshot can still lower first-seen.
    store.ingestBatch(
      snapshotBatch("77777777-7777-4000-8000-000000000012", [
        makeChronoSnapshot(veteran, {
          playerName: "Veteran",
          capturedAt: "2026-11-22T11:00:00Z",
          firstPlayedAt: "2025-09-15T08:00:00Z",
        }),
      ]),
    );

    const now = new Date("2026-11-22T12:01:00Z");
    expect(store.getPlayerProfile(veteran, now)?.player.firstSeenAt).toBe(
      "2025-09-15T08:00:00.000Z",
    );
    expect(store.getPlayerProfile(unknown, now)?.player.firstSeenAt).toBe(
      "2026-11-22T12:00:00.000Z",
    );
    expect(store.getOverview(now).kpis.newPlayers24h).toBe(1);
  } finally {
    store.close();
  }
});

test("accepts Floodgate Bedrock player UUIDs while keeping RFC checks for batch and event IDs", async () => {
  const store = StormStatsStore.open(":memory:");
  try {
    const ingestApp = createIngestApp({
      store,
      ingestToken: TEST_TOKEN,
      ingestEnabled: async () => true,
      staffRetentionMode: async () => "report",
      maxBodyBytes: 65_536,
    });
    const publicApp = createPublicApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: async () => true,
      now: () => FIXED_NOW,
    });

    const bedrockUuid = "00000000-0000-0000-0009-01F9E3D21001";
    const normalizedBedrockUuid = "00000000-0000-0000-0009-01f9e3d21001";
    const sessionId = "99999999-9999-4000-8000-000000000001";

    const bedrockBatch = {
      schemaVersion: 3,
      batchId: "99999999-9999-4000-8000-000000000002",
      serverName: "The Storm",
      sentAt: "2026-11-22T18:00:00Z",
      events: [
        {
          type: "session_started",
          eventId: "99999999-9999-4000-8000-000000000003",
          occurredAt: "2026-11-22T18:00:00Z",
          sessionId,
          playerUuid: bedrockUuid,
          playerName: ".BedrockBuilder",
          firstSeenAt: "2026-11-22T18:00:00Z",
          platform: "bedrock",
          clientVersion: "bedrock",
          clientBrand: "Geyser",
          joinAddress: "ts-mc.net",
          countryCode: null,
          countryName: null,
        },
        {
          type: "connection_bounce",
          eventId: "99999999-9999-4000-8000-000000000004",
          occurredAt: "2026-11-22T17:59:00Z",
          playerUuid: bedrockUuid,
          playerName: ".BedrockBuilder",
          category: "full",
          reason: "Server full",
          joinAddress: "ts-mc.net",
        },
      ],
      playerSnapshots: [
        {
          playerUuid: bedrockUuid,
          playerName: ".BedrockBuilder",
          capturedAt: "2026-11-22T18:00:00Z",
          nickname: null,
          primaryGroup: "default",
          crystals: 300,
          rwfCredits: 0,
          townName: null,
          townKind: null,
          townRole: null,
          townClaims: 0,
          powerLevel: 8,
          topSkill: "mining",
          topSkillLevel: 8,
          skills: { mining: 8 },
          tracks: {},
          questsCompleted: 3,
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
        },
      ],
      serverSnapshot: {
        capturedAt: "2026-11-22T19:59:00Z",
        onlinePlayers: [
          {
            uuid: bedrockUuid,
            name: ".BedrockBuilder",
            mode: "survival",
            world: "frontier",
            afk: false,
            pingMs: 45,
            sessionStartedAt: "2026-11-22T18:00:00Z",
          },
        ],
        maxPlayers: 64,
        townsCount: 0,
        towns: [],
        health: null,
        economy: null,
      },
      domainSnapshots: null,
    };

    const okRes = await ingestApp.request("/api/v1/ingest", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TEST_TOKEN}`,
      },
      body: JSON.stringify(bedrockBatch),
    });
    expect(okRes.status).toBe(200);

    // Non-RFC batchId must still fail strict generated-ID validation
    const invalidBatchIdRes = await ingestApp.request("/api/v1/ingest", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TEST_TOKEN}`,
      },
      body: JSON.stringify({
        ...bedrockBatch,
        batchId: normalizedBedrockUuid,
      }),
    });
    expect(invalidBatchIdRes.status).toBe(400);

    const profileRes = await publicApp.request(
      `/api/v1/players/${normalizedBedrockUuid}`,
    );
    expect(profileRes.status).toBe(200);
    const parsedProfile = PlayerProfileResponseSchema.parse(
      await profileRes.json(),
    );
    expect(parsedProfile.player.uuid).toBe(normalizedBedrockUuid);
    expect(parsedProfile.player.platform).toBe("bedrock");

    const overviewRes = await publicApp.request("/api/v1/overview");
    expect(overviewRes.status).toBe(200);
    const parsedOverview = ServerOverviewResponseSchema.parse(
      await overviewRes.json(),
    );
    expect(parsedOverview.onlinePlayers[0]?.uuid).toBe(normalizedBedrockUuid);
  } finally {
    store.close();
  }
});

test("migrates legacy v1 SQLite database on disk cleanly to v2 schema and scrubs non-player towns", async () => {
  const dbPath = path.join(
    os.tmpdir(),
    `storm-stats-v1-migration-${crypto.randomUUID()}.sqlite`,
  );
  const playerUuid = "aaaaaaaa-aaaa-4000-8000-000000000001";

  const legacyDb = new Database(dbPath, { create: true });
  legacyDb.run(`
    CREATE TABLE players (
      uuid TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_lower TEXT NOT NULL,
      nickname TEXT,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      platform TEXT NOT NULL DEFAULT 'java',
      client_version TEXT NOT NULL DEFAULT 'unknown',
      primary_group TEXT NOT NULL DEFAULT 'default',
      connected_ms INTEGER NOT NULL DEFAULT 0,
      active_ms INTEGER NOT NULL DEFAULT 0,
      sessions_count INTEGER NOT NULL DEFAULT 0,
      longest_session_ms INTEGER NOT NULL DEFAULT 0,
      ping_min_ms INTEGER,
      ping_sum_ms INTEGER NOT NULL DEFAULT 0,
      ping_count INTEGER NOT NULL DEFAULT 0,
      ping_max_ms INTEGER,
      pvp_kills INTEGER NOT NULL DEFAULT 0,
      pvp_deaths INTEGER NOT NULL DEFAULT 0,
      mob_kills INTEGER NOT NULL DEFAULT 0,
      mob_deaths INTEGER NOT NULL DEFAULT 0,
      env_deaths INTEGER NOT NULL DEFAULT 0,
      last_country_code TEXT,
      last_country_name TEXT,
      last_join_address TEXT,
      bounces_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE player_gameplay (
      player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
      player_name TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      coins INTEGER NOT NULL DEFAULT 0,
      town_name TEXT,
      town_role TEXT,
      town_claims INTEGER NOT NULL DEFAULT 0,
      power_level INTEGER NOT NULL DEFAULT 0,
      top_skill TEXT,
      top_skill_level INTEGER NOT NULL DEFAULT 0,
      skills_json TEXT NOT NULL DEFAULT '{}',
      tracks_json TEXT NOT NULL DEFAULT '{}',
      quests_completed INTEGER NOT NULL DEFAULT 0,
      arena_waves_json TEXT NOT NULL DEFAULT '{}',
      rwf_matches INTEGER NOT NULL DEFAULT 0,
      rwf_wins INTEGER NOT NULL DEFAULT 0,
      rwf_losses INTEGER NOT NULL DEFAULT 0,
      rwf_kills INTEGER NOT NULL DEFAULT 0,
      rwf_deaths INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX idx_gameplay_coins ON player_gameplay(coins DESC);

    CREATE TABLE server_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      server_name TEXT NOT NULL DEFAULT 'The Storm',
      last_ingest_at TEXT,
      snapshot_captured_at TEXT,
      max_players INTEGER NOT NULL DEFAULT 64,
      online_players_json TEXT NOT NULL DEFAULT '[]',
      peak_online_all_time INTEGER NOT NULL DEFAULT 0,
      peak_online_at TEXT,
      towns_json TEXT NOT NULL DEFAULT '[]'
    );
  `);

  legacyDb
    .query(
      `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
       VALUES (?, 'LegacyPlayer', 'legacyplayer', '2026-10-01T00:00:00Z', '2026-11-20T00:00:00Z')`,
    )
    .run(playerUuid);

  legacyDb
    .query(
      `INSERT INTO player_gameplay (
         player_uuid, player_name, captured_at, coins, town_name, town_role, town_claims, power_level
       ) VALUES (?, 'LegacyPlayer', '2026-11-20T00:00:00Z', 500, 'Altaria', 'officer', 32, 140)`,
    )
    .run(playerUuid);

  legacyDb
    .query(
      `INSERT INTO server_state (id, server_name, max_players, online_players_json, peak_online_all_time, towns_json)
       VALUES (1, 'The Storm', 64, '[]', 12, ?)`,
    )
    .run(
      JSON.stringify([
        { name: "Altaria", members: 7, claims: 64, kind: "player" },
        { name: "OldHeritage", members: 2, claims: 15, kind: "heritage" },
        { name: "SpawnProtected", members: 0, claims: 25, kind: "server" },
      ]),
    );
  legacyDb.close(false);

  const store = StormStatsStore.open(dbPath);
  try {
    const publicApp = createPublicApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: async () => true,
      now: () => FIXED_NOW,
    });

    const profile = PlayerProfileResponseSchema.parse(
      await requestJson(publicApp, `/api/v1/players/${playerUuid}`),
    );
    expect(profile.gameplay?.crystals).toBe(500);
    expect(profile.gameplay?.rwfCredits).toBe(0);
    expect(profile.gameplay?.townRole).toBe("assistant");
    expect(profile.gameplay?.townKind).toBeNull();

    const gameplay = GameplayOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/gameplay"),
    );
    expect(gameplay.economyTop[0]?.crystals).toBe(500);
    expect(gameplay.economyTop[0]?.townKind).toBeNull();
    expect(
      gameplay.towns.map((t) => ({
        name: t.name,
        members: t.members,
        claims: t.claims,
        kind: t.kind,
      })),
    ).toEqual([
      { name: "Altaria", members: 7, claims: 64, kind: "town" },
      { name: "OldHeritage", members: 2, claims: 15, kind: "heritage" },
    ]);
  } finally {
    store.close();
    for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      const file = Bun.file(candidate);
      if (await file.exists()) {
        await file.delete();
      }
    }
  }
});

function makePveKillEvent(opts: {
  readonly seq: number;
  readonly killerUuid: string;
  readonly killerName: string;
  readonly mobType: string;
  readonly weapon: string;
}): IngestBatch["events"][number] {
  return {
    type: "combat_event",
    eventId: `dddddddd-dddd-4000-8000-${String(opts.seq).padStart(12, "0")}`,
    occurredAt: `2026-11-22T17:${String(49 + opts.seq).padStart(2, "0")}:00Z`,
    sessionId: null,
    combatKind: "pve_kill",
    killerUuid: opts.killerUuid,
    killerName: opts.killerName,
    victimUuid: null,
    victimName: null,
    mobType: opts.mobType,
    weapon: opts.weapon,
    world: "frontier",
    mobLevel: null,
  };
}

function makePlayerSnapshot(opts: {
  readonly playerUuid: string;
  readonly playerName: string;
  readonly crystals: number;
  readonly townName: string | null;
  readonly townKind: "camp" | "town" | null;
}): IngestBatch["playerSnapshots"][number] {
  return {
    playerUuid: opts.playerUuid,
    playerName: opts.playerName,
    capturedAt: "2026-11-22T18:00:00Z",
    nickname: null,
    primaryGroup: "default",
    crystals: opts.crystals,
    rwfCredits: 0,
    townName: opts.townName,
    townKind: opts.townKind,
    townRole: opts.townName === null ? null : "owner",
    townClaims: opts.townName === null ? 0 : 4,
    powerLevel: 15,
    topSkill: "swords",
    topSkillLevel: 9,
    skills: { swords: 9, mining: 6 },
    tracks: {},
    questsCompleted: 2,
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

test("populates economyTop townKind and falls back PvP weapons to PvE kills until PvP kills exist", async () => {
  const store = StormStatsStore.open(":memory:");
  try {
    const campPlayerUuid = "bbbbbbbb-bbbb-4000-8000-000000000001";
    const townPlayerUuid = "bbbbbbbb-bbbb-4000-8000-000000000002";

    store.ingestBatch({
      schemaVersion: 3,
      batchId: "cccccccc-cccc-4000-8000-000000000001",
      serverName: "The Storm",
      sentAt: "2026-11-22T18:00:00Z",
      events: [
        makePveKillEvent({
          seq: 1,
          killerUuid: campPlayerUuid,
          killerName: "goodgamergg556",
          mobType: "ZOMBIE",
          weapon: "IRON_SWORD",
        }),
        makePveKillEvent({
          seq: 2,
          killerUuid: campPlayerUuid,
          killerName: "goodgamergg556",
          mobType: "CREEPER",
          weapon: "IRON_SWORD",
        }),
        makePveKillEvent({
          seq: 3,
          killerUuid: townPlayerUuid,
          killerName: "DuelistTwo",
          mobType: "SKELETON",
          weapon: "DIAMOND_SWORD",
        }),
        makePveKillEvent({
          seq: 4,
          killerUuid: townPlayerUuid,
          killerName: "DuelistTwo",
          mobType: "WITHER_SKELETON",
          weapon: "DIAMOND_SWORD",
        }),
        makePveKillEvent({
          seq: 5,
          killerUuid: townPlayerUuid,
          killerName: "DuelistTwo",
          mobType: "BLAZE",
          weapon: "DIAMOND_SWORD",
        }),
      ],
      playerSnapshots: [
        makePlayerSnapshot({
          playerUuid: campPlayerUuid,
          playerName: "goodgamergg556",
          crystals: 1200,
          townName: "goodgamergg556",
          townKind: "camp",
        }),
        makePlayerSnapshot({
          playerUuid: townPlayerUuid,
          playerName: "DuelistTwo",
          crystals: 800,
          townName: "Altaria",
          townKind: "town",
        }),
      ],
      serverSnapshot: null,
      domainSnapshots: null,
    });

    const publicApp = createPublicApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: async () => true,
      now: () => FIXED_NOW,
    });

    const gameplay = GameplayOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/gameplay"),
    );
    expect(gameplay.economyTop).toEqual([
      {
        uuid: campPlayerUuid,
        name: "goodgamergg556",
        skinHash: null,
        crystals: 1200,
        townName: "goodgamergg556",
        townKind: "camp",
      },
      {
        uuid: townPlayerUuid,
        name: "DuelistTwo",
        skinHash: null,
        crystals: 800,
        townName: "Altaria",
        townKind: "town",
      },
    ]);

    const pveOnlyPvp = PvpOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/pvp"),
    );
    expect(pveOnlyPvp.kpis.totalPvpKills).toBe(0);
    expect(pveOnlyPvp.kpis.totalMobKills).toBe(5);
    expect(pveOnlyPvp.kpis.deadliestWeapon).toBe("DIAMOND_SWORD");
    expect(pveOnlyPvp.topWeapons).toEqual([
      { weapon: "DIAMOND_SWORD", kills: 3, sharePercent: 60 },
      { weapon: "IRON_SWORD", kills: 2, sharePercent: 40 },
    ]);
    expect(
      pveOnlyPvp.topWarriors.map((w) => ({
        name: w.name,
        kills: w.kills,
        mobKills: w.mobKills,
        topWeapon: w.topWeapon,
      })),
    ).toEqual([
      {
        name: "DuelistTwo",
        kills: 0,
        mobKills: 3,
        topWeapon: "DIAMOND_SWORD",
      },
      {
        name: "goodgamergg556",
        kills: 0,
        mobKills: 2,
        topWeapon: "IRON_SWORD",
      },
    ]);

    // Once a PvP kill occurs, topWeapons and killer's topWeapon prefer PvP while PvE-only combatants retain their PvE weapon
    store.ingestBatch({
      schemaVersion: 3,
      batchId: "cccccccc-cccc-4000-8000-000000000002",
      serverName: "The Storm",
      sentAt: "2026-11-22T18:05:00Z",
      events: [
        {
          type: "combat_event",
          eventId: "dddddddd-dddd-4000-8000-000000000006",
          occurredAt: "2026-11-22T18:04:00Z",
          sessionId: null,
          combatKind: "pvp",
          killerUuid: townPlayerUuid,
          killerName: "DuelistTwo",
          victimUuid: campPlayerUuid,
          victimName: "goodgamergg556",
          mobType: null,
          weapon: "IRON_AXE",
          world: "frontier",
          mobLevel: null,
        },
      ],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    });

    const afterPvp = PvpOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/pvp"),
    );
    expect(afterPvp.kpis.totalPvpKills).toBe(1);
    expect(afterPvp.kpis.deadliestWeapon).toBe("IRON_AXE");
    expect(afterPvp.topWeapons).toEqual([
      { weapon: "IRON_AXE", kills: 1, sharePercent: 100 },
    ]);
    expect(
      afterPvp.topWarriors.map((w) => ({
        name: w.name,
        kills: w.kills,
        deaths: w.deaths,
        mobKills: w.mobKills,
        topWeapon: w.topWeapon,
      })),
    ).toEqual([
      {
        name: "DuelistTwo",
        kills: 1,
        deaths: 0,
        mobKills: 3,
        topWeapon: "IRON_AXE",
      },
      {
        name: "goodgamergg556",
        kills: 0,
        deaths: 1,
        mobKills: 2,
        topWeapon: "IRON_SWORD",
      },
    ]);
  } finally {
    store.close();
  }
});

test("hygiene: skips v2-UUID Citizens NPC ingest, purges legacy NPC rows on open, excludes MCList bot from KPIs, and exposes version/endReason diagnostics", async () => {
  const tmpDir = os.tmpdir();
  const dbPath = path.join(
    tmpDir,
    `storm-stats-hygiene-${Date.now().toString(36)}.sqlite`,
  );
  const humanUuid = "11111111-1111-4111-8111-111111111111";
  const npcUuid = "8333abf4-1245-2569-97ce-d61aa1b8dece";
  const mcListUuid = "807ed616-a77d-4a4a-9a0f-b3932ed1bbee";

  // Seed a pre-existing database with a leaked Citizens v2-UUID NPC row and fake PvP kill.
  const firstOpen = StormStatsStore.open(dbPath);
  firstOpen.close();
  const rawDb = new Database(dbPath);
  rawDb
    .query(
      `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at, pvp_kills)
       VALUES (?, 'Vaopol', 'vaopol', '2026-11-22T18:00:00Z', '2026-11-22T18:05:00Z', 1)`,
    )
    .run(humanUuid);
  rawDb
    .query(
      `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at, pvp_deaths)
       VALUES (?, 'Bridge Hobo', 'bridge hobo', '2026-11-22T18:01:00Z', '2026-11-22T18:01:00Z', 1)`,
    )
    .run(npcUuid);
  rawDb
    .query(
      `INSERT INTO combat_events (event_id, occurred_at, session_id, combat_kind, killer_uuid, killer_name, victim_uuid, victim_name, mob_type, weapon, world)
       VALUES ('eeeeeeee-eeee-4000-8000-000000000001', '2026-11-22T18:01:00Z', NULL, 'pvp', ?, 'Vaopol', ?, 'Bridge Hobo', NULL, 'IRON_SWORD', 'world')`,
    )
    .run(humanUuid, npcUuid);
  rawDb.close();

  const store = StormStatsStore.open(dbPath);
  try {
    // Startup migration purged the v2-UUID NPC row and reset Vaopol's synthetic PvP kill.
    expect(store.playerCount()).toBe(1);
    const vaopolProfile = store.getPlayerProfile(humanUuid, FIXED_NOW);
    expect(vaopolProfile?.combat.pvpKills).toBe(0);

    // Ingest new NPC combat event (must be skipped), human timeout session, config_drop bounce, and MCList bot probe.
    store.ingestBatch({
      schemaVersion: 3,
      batchId: "eeeeeeee-eeee-4000-8000-000000000010",
      serverName: "The Storm",
      sentAt: "2026-11-22T19:00:00Z",
      events: [
        {
          type: "combat_event",
          eventId: "eeeeeeee-eeee-4000-8000-000000000011",
          occurredAt: "2026-11-22T18:10:00Z",
          sessionId: null,
          combatKind: "pvp",
          killerUuid: humanUuid,
          killerName: "Vaopol",
          victimUuid: npcUuid,
          victimName: "Bridge Hobo",
          mobType: null,
          weapon: "IRON_SWORD",
          world: "world",
          mobLevel: null,
        },
        {
          type: "session_started",
          eventId: "eeeeeeee-eeee-4000-8000-000000000012",
          occurredAt: "2026-11-22T18:20:00Z",
          sessionId: "eeeeeeee-eeee-4000-8000-000000000101",
          playerUuid: humanUuid,
          playerName: "Vaopol",
          firstSeenAt: "2026-11-22T18:00:00Z",
          platform: "java",
          clientVersion: "1.21.9",
          clientBrand: "fabric",
          joinAddress: "mc.ts-mc.net",
          countryCode: "US",
          countryName: "United States",
        },
        {
          type: "session_ended",
          eventId: "eeeeeeee-eeee-4000-8000-000000000013",
          occurredAt: "2026-11-22T18:22:00Z",
          sessionId: "eeeeeeee-eeee-4000-8000-000000000101",
          playerUuid: humanUuid,
          playerName: "Vaopol",
          startedAt: "2026-11-22T18:20:00Z",
          connectedMs: 120_000,
          activeMs: 120_000,
          endReason: "timeout",
          pingMinMs: 70,
          pingAvgMs: 85,
          pingMaxMs: 110,
        },
        {
          type: "session_started",
          eventId: "eeeeeeee-eeee-4000-8000-000000000014",
          occurredAt: "2026-11-22T18:30:00Z",
          sessionId: "eeeeeeee-eeee-4000-8000-000000000102",
          playerUuid: mcListUuid,
          playerName: "MCList",
          firstSeenAt: "2026-11-22T18:30:00Z",
          platform: "java",
          clientVersion: "26.3",
          clientBrand: "vanilla",
          joinAddress: "mc.ts-mc.net",
          countryCode: "DE",
          countryName: "Germany",
        },
        {
          type: "session_ended",
          eventId: "eeeeeeee-eeee-4000-8000-000000000015",
          occurredAt: "2026-11-22T18:30:34Z",
          sessionId: "eeeeeeee-eeee-4000-8000-000000000102",
          playerUuid: mcListUuid,
          playerName: "MCList",
          startedAt: "2026-11-22T18:30:00Z",
          connectedMs: 34_000,
          activeMs: 34_000,
          endReason: "disconnect",
          pingMinMs: 160,
          pingAvgMs: 160,
          pingMaxMs: 160,
        },
        {
          type: "connection_bounce",
          eventId: "eeeeeeee-eeee-4000-8000-000000000016",
          occurredAt: "2026-11-22T18:40:00Z",
          playerUuid: "f8630187-4b40-4cdd-a976-8406676a56d4",
          playerName: "squigglyjbird",
          category: "config_drop",
          reason: "Disconnected before join",
          joinAddress: "mc.ts-mc.net",
        },
      ],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    });

    // NPC still absent; MCList exists in raw players table but is excluded from human KPIs.
    expect(store.getPlayerProfile(npcUuid, FIXED_NOW)).toBeNull();
    const publicApp = createPublicApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: async () => true,
      now: () => FIXED_NOW,
    });
    const staffApp = createStaffApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: async () => true,
      now: () => FIXED_NOW,
    });

    const overview = ServerOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/overview"),
    );
    expect(overview.kpis.totalPlayers).toBe(1);
    expect(overview.kpis.completedSessions30d).toBe(1);
    expect(overview.kpis.meanSessionMinutes30d).toBe(2);
    expect(
      overview.playerbaseGroups.regular +
        overview.playerbaseGroups.active +
        overview.playerbaseGroups.irregular +
        overview.playerbaseGroups.inactive,
    ).toBe(1);

    const activity = OnlineActivityResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/trends"),
    );
    expect(activity.firstSessionEngagement.completedFirstSessions).toBe(1);
    expect(
      activity.playerbaseGroups.regular +
        activity.playerbaseGroups.active +
        activity.playerbaseGroups.irregular +
        activity.playerbaseGroups.inactive,
    ).toBe(1);

    const staffNetwork = StaffNetworkResponseSchema.parse(
      await requestJson(staffApp, "/api/staff/network"),
    );
    const via1219 = staffNetwork.clientVersions.find(
      (v) => v.platform === "java" && v.clientVersion === "1.21.9",
    );
    expect(via1219).toBeDefined();
    expect(via1219?.pingAvgMs).toBe(85);
    expect(
      staffNetwork.sessionEndReasons.some(
        (r) => r.endReason === "timeout" && r.sessions === 1,
      ),
    ).toBe(true);

    const staffBounces = StaffBouncesResponseSchema.parse(
      await requestJson(staffApp, "/api/staff/bounces"),
    );
    expect(
      staffBounces.byCategory.find((c) => c.category === "config_drop")?.count,
    ).toBe(1);
  } finally {
    store.close();
  }
});

test("a nameless combat event keeps a player's name and names a new player Unknown player", async () => {
  const store = StormStatsStore.open(":memory:");
  try {
    const namedUuid = "5a5a5a5a-5a5a-4000-8000-000000000001";
    const namelessUuid = "5a5a5a5a-5a5a-4000-8000-000000000002";
    store.ingestBatch({
      schemaVersion: 3,
      batchId: "5b5b5b5b-5b5b-4000-8000-000000000001",
      serverName: "The Storm",
      sentAt: "2026-11-22T12:05:00Z",
      events: [
        {
          type: "session_started",
          eventId: "5c5c5c5c-5c5c-4000-8000-000000000001",
          occurredAt: "2026-11-22T12:00:00Z",
          sessionId: "5d5d5d5d-5d5d-4000-8000-000000000001",
          playerUuid: namedUuid,
          playerName: "Chrono",
          firstSeenAt: "2026-11-22T12:00:00Z",
          platform: "java",
          clientVersion: "26.3",
          clientBrand: "vanilla",
          joinAddress: "ts-mc.net",
          countryCode: null,
          countryName: null,
        },
        {
          type: "combat_event",
          eventId: "5c5c5c5c-5c5c-4000-8000-000000000002",
          occurredAt: "2026-11-22T12:01:00Z",
          sessionId: null,
          combatKind: "pvp",
          killerUuid: namelessUuid,
          killerName: null,
          victimUuid: namedUuid,
          victimName: null,
          mobType: null,
          weapon: "IRON_SWORD",
          world: "frontier",
          mobLevel: null,
        },
      ],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    });
    const publicApp = createPublicApp({
      store,
      publicEnabled: async () => true,
      now: () => FIXED_NOW,
      skinTextures: createTestSkinTextures(store),
    });
    const named = PlayerProfileResponseSchema.parse(
      await requestJson(publicApp, `/api/v1/players/${namedUuid}`),
    );
    expect(named.player.name).toBe("Chrono");
    const nameless = PlayerProfileResponseSchema.parse(
      await requestJson(publicApp, `/api/v1/players/${namelessUuid}`),
    );
    expect(nameless.player.name).toBe(UNKNOWN_PLAYER_NAME);
  } finally {
    store.close();
  }
});
