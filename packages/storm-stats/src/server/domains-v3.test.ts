import os from "node:os";
import path from "node:path";
import { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import { IngestBatchAckSchema } from "@shepherdjerred/storm-stats/server/ingest/ack.ts";
import {
  BOUNCE_CATEGORIES,
  COMBAT_KINDS,
  END_REASONS,
  GAME_MODES,
  INGEST_CONTRACT,
  OnlinePlayerSummarySchema,
  PLATFORMS,
  PlayersDirectoryResponseSchema,
  ServerOverviewResponseSchema,
  STORM_TRACKS,
  WORLD_BUCKETS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  EconomyOverviewResponseSchema,
  MinigamesOverviewResponseSchema,
  ProgressionOverviewResponseSchema,
  RwfMatchDetailResponseSchema,
  ServerHealthResponseSchema,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { SeasonalOverviewResponseSchema } from "@shepherdjerred/storm-stats/shared/seasonal-contracts.ts";
import { PvpOverviewResponseSchema } from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import {
  ADVANCEMENT_NAMESPACES,
  ADVANCEMENT_TABS,
  ARENA_RUN_MODES,
  CreativePlotSnapshotSchema,
  DomainSnapshotsSchema,
  EconomyFlowSnapshotSchema,
  EconomySummarySnapshotSchema,
  PlayerArenaDetailSnapshotSchema,
  PlayerBotBondSchema,
  PlayerJourneySchema,
  PlayerProgressionSnapshotSchema,
  PlayerResourcesSchema,
  PlayerRwfDetailSnapshotSchema,
  PlayerRwfKitSchema,
  PlayerVanillaStatsSchema,
  PlayerWorldExtrasSchema,
  RwfBotSnapshotSchema,
  RwfMapSnapshotSchema,
  RwfMatchPlayerSchema,
  SHARD_OUTCOMES,
  ServerHealthSnapshotSchema,
  ShopMarketItemSnapshotSchema,
  ShopMarketSnapshotSchema,
  ShopMerchantSnapshotSchema,
  IngestStargateNetworkSchema,
  SurvivalArenaProgressSchema,
  TOWN_KINDS,
  TownSummarySnapshotSchema,
  WorldHealthSnapshotSchema,
  type ServerHealthSnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  SeasonalActiveEventSnapshotSchema,
  SeasonalActivitySnapshotSchema,
  SeasonalSnapshotSchema,
  SeasonalStandingSnapshotSchema,
  SeasonalUpcomingEventSnapshotSchema,
} from "@shepherdjerred/storm-stats/shared/ingest/seasonal-schemas.ts";
import {
  GameCounterRowSchema,
  GameCounterTrackedSchema,
  GameCountersEventSchema,
} from "@shepherdjerred/storm-stats/shared/ingest-game-counters.ts";
import * as gameplay from "@shepherdjerred/storm-stats/shared/ingest-gameplay.ts";
import {
  CombatEventSchema,
  ConnectionBounceContextSchema,
  ConnectionBounceEventSchema,
  IngestBatchSchema,
  IngestEventSchema,
  PlayerGameplaySnapshotSchema,
  ServerSnapshotSchema,
  SessionEndedEventSchema,
  SessionIntervalEventSchema,
  SessionStartedEventSchema,
  type IngestBatch,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  ArenaRunCompletedEventSchema,
  ArenaRunPlayerSchema,
} from "@shepherdjerred/storm-stats/shared/ingest/arena-runs.ts";
import { GateOwnerSchema } from "@shepherdjerred/storm-stats/shared/ingest/gate-owners.ts";
import { PlayerProfileResponseSchema } from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  PROTECTION_ACTIONS,
  PROTECTION_LANDS,
  PROTECTION_REASONS,
  ProtectionDenialRowSchema,
  ProtectionDenialsEventSchema,
  TRAVEL_ROUTES,
  WORLD_CHANGE_ANOMALIES,
  WORLD_CHANGE_CAUSES,
  WorldChangeEventSchema,
} from "@shepherdjerred/storm-stats/shared/travel-contract.ts";
import { createIngestApp } from "./app.ts";
import { ingestBatchInTransaction } from "./ingest/batch.ts";
import { initializeSchema } from "./schema.ts";
import { StormStatsStore } from "./store.ts";
import { openSeededTestApps, requestJson } from "./test-harness.ts";

const FIXED_NOW = new Date("2026-11-22T20:00:00Z");
const TEST_TOKEN = "storm-stats-v3-unit-test-bearer-token-0001";

test("schemaVersion 3 Zod schemas match contracts/ingest-v1.json 1-to-1", () => {
  expect(INGEST_CONTRACT.schemaVersion).toBe(3);
  expect([...PLATFORMS]).toEqual(INGEST_CONTRACT.platforms);
  expect([...GAME_MODES]).toEqual(INGEST_CONTRACT.modes);
  expect([...WORLD_BUCKETS]).toEqual(INGEST_CONTRACT.worlds);
  expect([...COMBAT_KINDS]).toEqual(INGEST_CONTRACT.combatKinds);
  expect([...END_REASONS]).toEqual(INGEST_CONTRACT.endReasons);
  expect([...BOUNCE_CATEGORIES]).toEqual(INGEST_CONTRACT.bounceCategories);
  expect([...TOWN_KINDS]).toEqual(INGEST_CONTRACT.townKinds);
  expect([...SHARD_OUTCOMES]).toEqual(INGEST_CONTRACT.shardOutcomes);
  expect([...ARENA_RUN_MODES]).toEqual(INGEST_CONTRACT.arenaRunModes);
  expect([...ADVANCEMENT_NAMESPACES]).toEqual(
    INGEST_CONTRACT.advancementNamespaces,
  );
  expect([...ADVANCEMENT_TABS]).toEqual(INGEST_CONTRACT.advancementTabs);
  expect([...WORLD_CHANGE_CAUSES]).toEqual(INGEST_CONTRACT.worldChangeCauses);
  expect([...TRAVEL_ROUTES]).toEqual(INGEST_CONTRACT.travelRoutes);
  expect([...WORLD_CHANGE_ANOMALIES]).toEqual(
    INGEST_CONTRACT.worldChangeAnomalies,
  );
  expect([...PROTECTION_ACTIONS]).toEqual(INGEST_CONTRACT.protectionActions);
  expect([...PROTECTION_REASONS]).toEqual(INGEST_CONTRACT.protectionReasons);
  expect([...PROTECTION_LANDS]).toEqual(INGEST_CONTRACT.protectionLands);
  expect(
    IngestEventSchema.options
      .map((option) => option.shape.type.value)
      .toSorted(),
  ).toEqual(INGEST_CONTRACT.eventTypes.toSorted());

  expect(Object.keys(IngestBatchSchema.shape)).toEqual(
    INGEST_CONTRACT.batchFields,
  );

  expect(Object.keys(SessionStartedEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.session_started,
  );
  expect(Object.keys(SessionIntervalEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.session_interval,
  );
  expect(Object.keys(SessionEndedEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.session_ended,
  );
  expect(Object.keys(CombatEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.combat_event,
  );
  expect(Object.keys(ConnectionBounceEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.connection_bounce,
  );
  expect(Object.keys(ConnectionBounceContextSchema.shape)).toEqual(
    INGEST_CONTRACT.connectionBounceContextFields,
  );
  expect(Object.keys(gameplay.RwfMatchCompletedEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.rwf_match_completed,
  );
  expect(Object.keys(ArenaRunCompletedEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.arena_run_completed,
  );
  expect(Object.keys(gameplay.ShardUpgradeEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.shard_upgrade,
  );
  expect(Object.keys(gameplay.AdvancementUnlockedEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.advancement_unlocked,
  );
  expect(Object.keys(WorldChangeEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.world_change,
  );
  expect(Object.keys(ProtectionDenialsEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.protection_denials,
  );
  expect(Object.keys(ProtectionDenialRowSchema.shape)).toEqual(
    INGEST_CONTRACT.protectionDenialFields,
  );
  expect(Object.keys(GameCountersEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.game_counters,
  );
  expect(Object.keys(GameCounterRowSchema.shape)).toEqual(
    INGEST_CONTRACT.gameCounterFields,
  );
  expect(Object.keys(GameCounterTrackedSchema.shape)).toEqual(
    INGEST_CONTRACT.gameCounterTrackedFields,
  );

  expect(Object.keys(RwfMatchPlayerSchema.shape)).toEqual(
    INGEST_CONTRACT.rwfMatchPlayerFields,
  );
  expect(Object.keys(ArenaRunPlayerSchema.shape)).toEqual(
    INGEST_CONTRACT.arenaRunPlayerFields,
  );
  expect(Object.keys(PlayerGameplaySnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.playerSnapshotFields,
  );
  expect(Object.keys(PlayerProgressionSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.playerProgressionFields,
  );
  expect(Object.keys(PlayerRwfDetailSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.playerRwfDetailFields,
  );
  expect(Object.keys(PlayerRwfKitSchema.shape)).toEqual(
    INGEST_CONTRACT.playerRwfKitFields,
  );
  expect(Object.keys(PlayerBotBondSchema.shape)).toEqual(
    INGEST_CONTRACT.playerBotBondFields,
  );
  expect(Object.keys(PlayerArenaDetailSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.playerArenaDetailFields,
  );
  expect(Object.keys(SurvivalArenaProgressSchema.shape)).toEqual(
    INGEST_CONTRACT.survivalArenaProgressFields,
  );
  expect(Object.keys(PlayerVanillaStatsSchema.shape)).toEqual(
    INGEST_CONTRACT.playerVanillaStatsFields,
  );
  expect(Object.keys(PlayerWorldExtrasSchema.shape)).toEqual(
    INGEST_CONTRACT.playerWorldExtrasFields,
  );
  expect(Object.keys(PlayerResourcesSchema.shape)).toEqual(
    INGEST_CONTRACT.playerResourceFields,
  );
  expect(Object.keys(PlayerJourneySchema.shape)).toEqual(
    INGEST_CONTRACT.playerJourneyFields,
  );
  expect(Object.keys(ServerSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.serverSnapshotFields,
  );
  expect(Object.keys(OnlinePlayerSummarySchema.shape)).toEqual(
    INGEST_CONTRACT.onlinePlayerFields,
  );
  expect(Object.keys(TownSummarySnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.townSummaryFields,
  );
  expect(Object.keys(ServerHealthSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.serverHealthFields,
  );
  expect(Object.keys(WorldHealthSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.worldHealthFields,
  );
  expect(Object.keys(EconomySummarySnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.economySummaryFields,
  );
  expect(Object.keys(EconomyFlowSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.economyFlowFields,
  );
  expect(Object.keys(DomainSnapshotsSchema.shape)).toEqual(
    INGEST_CONTRACT.domainSnapshotsFields,
  );
  expect(Object.keys(ShopMarketSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.shopMarketFields,
  );
  expect(Object.keys(ShopMarketItemSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.shopMarketItemFields,
  );
  expect(Object.keys(ShopMerchantSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.shopMerchantFields,
  );
  expect(Object.keys(CreativePlotSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.creativePlotFields,
  );
  expect(Object.keys(IngestStargateNetworkSchema.shape)).toEqual(
    INGEST_CONTRACT.stargateNetworkFields,
  );
  expect(Object.keys(GateOwnerSchema.shape)).toEqual(
    INGEST_CONTRACT.gateOwnerFields,
  );
  expect(Object.keys(RwfBotSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.rwfBotFields,
  );
  expect(Object.keys(RwfMapSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.rwfMapFields,
  );
  expect(Object.keys(SeasonalSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.seasonalSnapshotFields,
  );
  expect(Object.keys(SeasonalActiveEventSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.seasonalActiveEventFields,
  );
  expect(Object.keys(SeasonalUpcomingEventSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.seasonalUpcomingEventFields,
  );
  expect(Object.keys(SeasonalActivitySnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.seasonalActivityFields,
  );
  expect(Object.keys(SeasonalStandingSnapshotSchema.shape)).toEqual(
    INGEST_CONTRACT.seasonalStandingFields,
  );
});

test("all v3 domain endpoints, enriched overview/pvp/player endpoints, and publicEnabled gate work on seeded data", async () => {
  const { store, publicApp, staffApp, setPublicEnabled } =
    openSeededTestApps(FIXED_NOW);
  try {
    // Overview liveHealth + highlights
    const overview = ServerOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/overview"),
    );
    expect(overview.liveHealth).not.toBeNull();
    expect(overview.liveHealth?.tps1m).toBeGreaterThan(19);
    expect(overview.liveHealth?.windmillRaining).toBe(true);
    expect(overview.highlights.totalCrystalsInCirculation).toBeGreaterThan(0);
    expect(overview.highlights.activeChestShops).toBe(64);
    expect(overview.highlights.totalRwfMatches).toBeGreaterThan(0);
    expect(overview.highlights.totalStormShardsUpgraded).toBeGreaterThan(0);
    expect(overview.highlights.totalAdvancementsUnlocked).toBeGreaterThan(0);

    // Progression
    const prog = ProgressionOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/progression"),
    );
    expect(prog.kpis.stormVForged).toBeGreaterThanOrEqual(2);
    expect(prog.kpis.totalSpellCasts).toBeGreaterThan(0);
    expect(prog.kpis.totalBlocksMined).toBeGreaterThan(0);
    expect(prog.advancementTabSummary).toHaveLength(7);
    expect(prog.advancementLeaders.length).toBeGreaterThan(10);
    expect(prog.recentAdvancements).toHaveLength(10);
    expect(Object.keys(prog.skillsByCategory)).toHaveLength(20);
    expect(prog.trackDistribution).toHaveLength(STORM_TRACKS.length);
    expect(prog.trackMasters.length).toBeGreaterThan(0);
    expect(prog.shardHallOfFame).toHaveLength(12);
    expect(prog.shardTierCounts.length).toBeGreaterThan(0);
    expect(prog.topSpells.length).toBeGreaterThan(10);
    expect(prog.topSpellcasters.length).toBeGreaterThan(10);
    expect(prog.questLeaders.length).toBeGreaterThan(10);
    expect(prog.vanillaLeaders.blocksMined.length).toBe(15);
    expect(prog.vanillaLeaders.elytraKm.length).toBe(15);

    // Seasonal events
    const seasonal = SeasonalOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/seasonal"),
    );
    expect(seasonal.snapshot).not.toBeNull();
    expect(seasonal.snapshot?.timeZone).toBe("America/Los_Angeles");
    expect(seasonal.snapshot?.activeEvents).toHaveLength(1);
    expect(seasonal.snapshot?.activeEvents[0]?.activities).toHaveLength(3);
    expect(seasonal.snapshot?.upcomingEvents).toHaveLength(1);

    // Economy
    const econ = EconomyOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/economy"),
    );
    expect(econ.supply.totalPlayerCrystals).toBeGreaterThan(0);
    expect(econ.supply.totalTownCrystals).toBeGreaterThan(0);
    expect(econ.supply.totalTowns).toBe(5);
    expect(econ.supply.totalCamps).toBeGreaterThanOrEqual(1);
    expect(econ.supply.totalCreativePlots).toBe(4);
    expect(econ.supply.totalStargates).toBeGreaterThan(0);
    expect(econ.dailyFlows.length).toBe(70);
    expect(econ.baltop.length).toBe(28);
    expect(econ.shopMarket.topItems).toHaveLength(6);
    expect(econ.shopMarket.topMerchants).toHaveLength(5);
    expect(econ.towns).toHaveLength(7);
    expect(econ.stargateNetworks).toHaveLength(4); // not the private one
    expect(econ.creativePlots).toHaveLength(4);
    expect(
      econ.creativePlots.filter((plot) => plot.biome === null),
    ).toHaveLength(1);

    // Minigames + RWF Match detail
    const mini = MinigamesOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/minigames"),
    );
    expect(mini.rwfKpis.totalMatches).toBeGreaterThan(0);
    expect(mini.rwfKpis.activeMatches).toBe(1);
    expect(mini.rwfLeaders.length).toBeGreaterThan(0);
    expect(mini.rwfKits.length).toBeGreaterThan(5);
    expect(mini.rwfMaps).toHaveLength(6);
    expect(mini.rwfRecentMatches).toHaveLength(8);
    expect(mini.rwfBots).toHaveLength(6);
    expect(mini.arenaKpis.totalRuns).toBeGreaterThan(0);
    expect(mini.arenaKpis.activeRuns).toBe(1);
    expect(mini.arenaLeaders.length).toBeGreaterThan(0);
    expect(mini.arenaRecentRuns).toHaveLength(12);
    expect(mini.survivalArenaLeaders.length).toBeGreaterThan(0);

    const firstMatchId = mini.rwfRecentMatches[0]?.matchId ?? "";
    const matchDetail = RwfMatchDetailResponseSchema.parse(
      await requestJson(
        publicApp,
        `/api/v1/minigames/rwf/matches/${firstMatchId}`,
      ),
    );
    expect(matchDetail.matchId).toBe(firstMatchId);
    expect(matchDetail.players).toHaveLength(6);

    const missingMatch = await publicApp.request(
      "/api/v1/minigames/rwf/matches/does-not-exist",
    );
    expect(missingMatch.status).toBe(404);

    // Server Health windows
    const health24h = ServerHealthResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/server-health"),
    );
    expect(health24h.window).toBe("24h");
    expect(health24h.latest).not.toBeNull();
    expect(health24h.latest?.worlds).toHaveLength(5);
    expect(health24h.latest?.windmillRaining).toBe(true);
    expect(health24h.series.length).toBeGreaterThanOrEqual(12);

    const health7d = ServerHealthResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/server-health?window=7d"),
    );
    expect(health7d.window).toBe("7d");
    expect(health7d.series.length).toBeGreaterThan(health24h.series.length);

    // PvP v3 additions
    const pvp = PvpOverviewResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/pvp"),
    );
    expect(pvp.highestMobKills.length).toBeGreaterThan(0);
    expect(pvp.bossSlayers.length).toBeGreaterThan(0);
    expect(pvp.survivalStreaks.length).toBeGreaterThan(0);
    expect(pvp.recentKills.some((k) => k.mobLevel !== null)).toBe(true);

    // Players directory new sort fields
    for (const sort of [
      "advancements",
      "rwfWins",
      "questPoints",
      "blocksMined",
    ]) {
      const dir = PlayersDirectoryResponseSchema.parse(
        await requestJson(
          publicApp,
          `/api/v1/players?sort=${sort}&pageSize=10`,
        ),
      );
      expect(dir.items).toHaveLength(10);
    }

    // Player profile v3 domains
    const jerred = PlayerProfileResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/players/Jerred"),
    );
    expect(jerred.progression).not.toBeNull();
    expect(jerred.progression?.recentAdvancements.length).toBeGreaterThan(0);
    expect(jerred.progression?.recentShardUpgrades.length).toBeGreaterThan(0);
    expect(jerred.vanilla).not.toBeNull();
    expect(jerred.vanilla?.blocksMined).toBeGreaterThan(0);
    expect(jerred.economy.merchantRevenue).toBeGreaterThan(0);
    expect(jerred.economy.creativePlots.length).toBe(1);
    expect(jerred.minigames.rwfDetail).not.toBeNull();
    expect(jerred.minigames.recentRwfMatches.length).toBeGreaterThan(0);
    expect(jerred.minigames.arenaDetail).not.toBeNull();
    expect(jerred.minigames.recentArenaRuns.length).toBeGreaterThan(0);

    // publicEnabled=false gates all new public endpoints (503) while staff stays 200
    setPublicEnabled(false);
    for (const endpoint of [
      "/api/v1/progression",
      "/api/v1/seasonal",
      "/api/v1/economy",
      "/api/v1/minigames",
      `/api/v1/minigames/rwf/matches/${firstMatchId}`,
      "/api/v1/server-health",
    ]) {
      const pubRes = await publicApp.request(endpoint);
      expect(pubRes.status).toBe(503);
      const staffRes = await staffApp.request(endpoint);
      expect(staffRes.status).toBe(200);
    }
  } finally {
    store.close();
  }
});

function makeTestHealth(
  raining: boolean,
  moonPhase: number,
): ServerHealthSnapshot {
  return {
    tps1m: raining ? 20 : 19.9,
    tps5m: raining ? 20 : 19.9,
    tps15m: raining ? 20 : 19.9,
    msptAvg: raining ? 12 : 15,
    msptP95: raining ? 18 : 22,
    msptMax: raining ? 24 : 30,
    heapUsedMb: 4096,
    heapMaxMb: 12_288,
    activeBots: 4,
    activeRwfMatches: raining ? 1 : 0,
    activeArenaRuns: 0,
    windmillRaining: raining,
    windmillThundering: false,
    moonPhase,
    worlds: [
      {
        world: "frontier",
        players: 1,
        loadedChunks: 400,
        entities: 250,
        dayTime: 6000,
        raining,
        thundering: false,
      },
    ],
  };
}

test("deduplicates all 4 new v3 event types and prunes server health samples older than 30 days", async () => {
  const store = StormStatsStore.open(":memory:");
  try {
    const ingestApp = createIngestApp({
      store,
      ingestToken: TEST_TOKEN,
      ingestEnabled: async () => true,
      staffRetentionMode: async () => "report",
      maxBodyBytes: 65_536,
    });
    const playerUuid = "12121212-1212-4000-8000-000000000001";

    const batch: IngestBatch = {
      schemaVersion: 3,
      batchId: "34343434-3434-4000-8000-000000000001",
      serverName: "The Storm",
      sentAt: "2026-10-15T12:00:00Z",
      events: [
        {
          type: "rwf_match_completed",
          eventId: "56565656-5656-4000-8000-000000000001",
          occurredAt: "2026-10-15T11:55:00Z",
          matchId: "rwf-match-001",
          mapId: "citadel",
          startedAt: "2026-10-15T11:48:00Z",
          endedAt: "2026-10-15T11:55:00Z",
          durationMs: 420_000,
          winnerTeam: "red",
          endReason: "bomb_detonated",
          humansCount: 1,
          botsCount: 1,
          players: [
            {
              uuid: playerUuid,
              name: "IdemHero",
              team: "red",
              kit: "Trooper",
              outcome: "win",
              kills: 7,
              deaths: 2,
              assists: 3,
              damageDealt: 184.5,
              damageTaken: 90,
              arms: 1,
              defuses: 0,
              explosions: 1,
              streaksEarned: 1,
              abilityUses: 4,
              shotsFired: 50,
              shotsHit: 25,
              steaks: 3,
              timeAliveMs: 360_000,
              creditsPaid: 85,
            },
          ],
        },
        {
          type: "arena_run_completed",
          eventId: "56565656-5656-4000-8000-000000000002",
          occurredAt: "2026-10-15T11:56:00Z",
          runId: "arena-run-001",
          arenaId: "colosseum",
          mode: "classic",
          startedAt: "2026-10-15T11:40:00Z",
          endedAt: "2026-10-15T11:56:00Z",
          wavesCleared: 28,
          victory: true,
          ominousTier: 2,
          players: [
            {
              uuid: playerUuid,
              name: "IdemHero",
              arenaClass: "Knight",
              kills: 42,
              deaths: 1,
              crystalsEarned: 450,
              vaultsClaimed: 2,
              survivalXp: 0,
            },
          ],
        },
        {
          type: "shard_upgrade",
          eventId: "56565656-5656-4000-8000-000000000003",
          occurredAt: "2026-10-15T11:57:00Z",
          playerUuid,
          playerName: "IdemHero",
          itemMaterial: "NETHERITE_SWORD",
          fromTier: 4,
          toTier: 5,
          outcome: "upgraded",
          shardsSpent: 16,
          world: "frontier",
        },
        {
          type: "advancement_unlocked",
          eventId: "56565656-5656-4000-8000-000000000004",
          occurredAt: "2026-10-15T11:58:00Z",
          playerUuid,
          playerName: "IdemHero",
          advancementKey: "thestorm:b_tracks/storm_forged_v",
          namespace: "thestorm",
          tab: "b_tracks",
          title: "Storm Forged V",
        },
      ],
      playerSnapshots: [],
      serverSnapshot: {
        capturedAt: "2026-10-15T12:00:00Z",
        onlinePlayers: [],
        maxPlayers: 64,
        townsCount: 0,
        towns: [],
        health: makeTestHealth(false, 3),
        economy: null,
      },
      domainSnapshots: null,
    };

    const post = (payload: IngestBatch) =>
      ingestApp.request("/api/v1/ingest", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TEST_TOKEN}`,
        },
        body: JSON.stringify(payload),
      });

    const firstRes = await post(batch);
    const firstAck = IngestBatchAckSchema.parse(await firstRes.json());
    expect(firstAck.acceptedEvents).toBe(4);
    expect(firstAck.duplicateEvents).toBe(0);

    const replayRes = await post(batch);
    const replayAck = IngestBatchAckSchema.parse(await replayRes.json());
    expect(replayAck.acceptedEvents).toBe(0);
    expect(replayAck.duplicateEvents).toBe(4);

    // Send a health sample 35 days later: the Oct 15 sample must be pruned!
    const laterBatch: IngestBatch = {
      schemaVersion: 3,
      batchId: "34343434-3434-4000-8000-000000000002",
      serverName: "The Storm",
      sentAt: "2026-11-22T12:00:00Z",
      events: [],
      playerSnapshots: [],
      serverSnapshot: {
        capturedAt: "2026-11-22T12:00:00Z",
        onlinePlayers: [],
        maxPlayers: 64,
        townsCount: 0,
        towns: [],
        health: makeTestHealth(true, 5),
        economy: null,
      },
      domainSnapshots: null,
    };
    const laterRes = await post(laterBatch);
    expect(laterRes.status).toBe(200);

    const health30d = store.getServerHealth("30d", "2026-11-22T13:00:00Z");
    expect(health30d.series).toHaveLength(1);
    expect(health30d.series[0]?.capturedAt).toBe("2026-11-22T12:00:00.000Z");
    expect(health30d.latest?.windmillRaining).toBe(true);
  } finally {
    store.close();
  }
});

test("migrates on-disk v2 SQLite database cleanly to v3 and accepts v3 ingests", async () => {
  const dbPath = path.join(
    os.tmpdir(),
    `storm-stats-v2-migration-${crypto.randomUUID()}.sqlite`,
  );
  const playerUuid = "eeeeeeee-eeee-4000-8000-000000000001";

  const v2Db = new Database(dbPath, { create: true });
  v2Db.run(`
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

    CREATE TABLE combat_events (
      event_id TEXT PRIMARY KEY,
      occurred_at TEXT NOT NULL,
      session_id TEXT,
      combat_kind TEXT NOT NULL,
      killer_uuid TEXT,
      killer_name TEXT,
      victim_uuid TEXT,
      victim_name TEXT,
      mob_type TEXT,
      weapon TEXT NOT NULL,
      world TEXT NOT NULL
    );

    CREATE TABLE player_gameplay (
      player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
      player_name TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      crystals INTEGER NOT NULL DEFAULT 0,
      rwf_credits INTEGER NOT NULL DEFAULT 0,
      town_name TEXT,
      town_kind TEXT,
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

  v2Db
    .query(
      `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
       VALUES (?, 'V2Veteran', 'v2veteran', '2026-09-01T00:00:00Z', '2026-11-20T00:00:00Z')`,
    )
    .run(playerUuid);
  v2Db
    .query(
      `INSERT INTO combat_events (event_id, occurred_at, combat_kind, killer_uuid, killer_name, mob_type, weapon, world)
       VALUES ('f1f1f1f1-f1f1-4000-8000-000000000001', '2026-11-19T12:00:00Z', 'pve_kill', ?, 'V2Veteran', 'Zombie', 'Diamond Sword', 'frontier')`,
    )
    .run(playerUuid);
  v2Db
    .query(
      `INSERT INTO player_gameplay (player_uuid, player_name, captured_at, crystals, town_name, town_kind)
       VALUES (?, 'V2Veteran', '2026-11-20T00:00:00Z', 1200, 'Altaria', 'town')`,
    )
    .run(playerUuid);
  v2Db
    .query(
      `INSERT INTO server_state (id, server_name, max_players, online_players_json, peak_online_all_time, towns_json)
       VALUES (1, 'The Storm', 64, '[]', 10, ?)`,
    )
    .run(
      JSON.stringify([
        { name: "Altaria", members: 6, claims: 50, kind: "player" },
        { name: "LegacyRuins", members: 0, claims: 12, kind: "heritage" },
        { name: "SpawnZone", members: 0, claims: 20, kind: "server" },
      ]),
    );
  v2Db.close(false);

  const store = StormStatsStore.open(dbPath);
  try {
    const economy = EconomyOverviewResponseSchema.parse(
      store.getEconomyOverview(FIXED_NOW),
    );
    expect(economy.towns.map((t) => [t.name, t.kind])).toEqual([
      ["Altaria", "town"],
      ["LegacyRuins", "heritage"],
    ]);

    const pvp = PvpOverviewResponseSchema.parse(
      store.getPvpOverview(FIXED_NOW),
    );
    expect(pvp.recentKills).toHaveLength(1);
    expect(pvp.recentKills[0]?.mobLevel).toBeNull();

    const profile = PlayerProfileResponseSchema.parse(
      store.getPlayerProfile(playerUuid, FIXED_NOW),
    );
    expect(profile.gameplay?.crystals).toBe(1200);
    expect(profile.progression).toBeNull();
    expect(profile.vanilla).toBeNull();
    expect(profile.economy.chestShopsOwned).toBe(0);

    // Subsequent v3 ingest works seamlessly on upgraded DB
    const ack = store.ingestBatch({
      schemaVersion: 3,
      batchId: "f2f2f2f2-f2f2-4000-8000-000000000001",
      serverName: "The Storm",
      sentAt: "2026-11-22T19:00:00Z",
      events: [
        {
          type: "shard_upgrade",
          eventId: "f2f2f2f2-f2f2-4000-8000-000000000002",
          occurredAt: "2026-11-22T18:59:00Z",
          playerUuid,
          playerName: "V2Veteran",
          itemMaterial: "NETHERITE_SWORD",
          fromTier: 4,
          toTier: 5,
          outcome: "upgraded",
          shardsSpent: 16,
          world: "frontier",
        },
      ],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    });
    expect(ack.acceptedEvents).toBe(1);
    const prog = ProgressionOverviewResponseSchema.parse(
      store.getProgressionOverview(FIXED_NOW),
    );
    expect(prog.kpis.stormVForged).toBe(1);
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

test("profile highestMobLevelSlain includes combat events and stale health is omitted from liveHealth", () => {
  const store = StormStatsStore.open(":memory:");
  const playerUuid = "f1f1f1f1-f1f1-4000-8000-000000000099";
  try {
    store.ingestBatch({
      schemaVersion: 3,
      batchId: "f2f2f2f2-f2f2-4000-8000-000000000010",
      serverName: "The Storm",
      sentAt: "2026-11-22T17:00:00Z",
      events: [
        {
          type: "combat_event",
          eventId: "f2f2f2f2-f2f2-4000-8000-000000000011",
          occurredAt: "2026-11-22T16:59:30Z",
          sessionId: null,
          combatKind: "pve_kill",
          killerUuid: playerUuid,
          killerName: "MobHunter",
          victimUuid: null,
          victimName: null,
          mobType: "WARDEN",
          weapon: "NETHERITE_SWORD",
          world: "frontier",
          mobLevel: 42,
        },
      ],
      playerSnapshots: [],
      serverSnapshot: {
        capturedAt: "2026-11-22T17:00:00Z",
        onlinePlayers: [],
        maxPlayers: 100,
        townsCount: 0,
        towns: [],
        health: {
          tps1m: 19.9,
          tps5m: 19.9,
          tps15m: 19.9,
          msptAvg: 12,
          msptP95: 18,
          msptMax: 24,
          heapUsedMb: 4000,
          heapMaxMb: 12_288,
          activeBots: 0,
          activeRwfMatches: 0,
          activeArenaRuns: 0,
          windmillRaining: false,
          windmillThundering: false,
          moonPhase: 0,
          worlds: [],
        },
        economy: null,
      },
      domainSnapshots: null,
    });
    const profileAfterKill = PlayerProfileResponseSchema.parse(
      store.getPlayerProfile(playerUuid, "2026-11-22T17:05:00Z"),
    );
    expect(profileAfterKill.progression).toBeNull();
    expect(profileAfterKill.combat.highestMobLevelSlain).toBe(42);

    const staleOverview = ServerOverviewResponseSchema.parse(
      store.getOverview("2026-11-22T18:00:00Z"),
    );
    expect(staleOverview.liveHealth).toBeNull();
    const freshOverview = ServerOverviewResponseSchema.parse(
      store.getOverview("2026-11-22T17:05:00Z"),
    );
    expect(freshOverview.liveHealth).not.toBeNull();
  } finally {
    store.close();
  }
});

test("migrates a creative_plots table with NOT NULL biome and keeps its rows", () => {
  const db = new Database(":memory:");
  db.run(`
    CREATE TABLE creative_plots (
      plot_x INTEGER NOT NULL,
      plot_z INTEGER NOT NULL,
      owner_uuid TEXT NOT NULL,
      owner_name TEXT NOT NULL,
      name TEXT,
      description TEXT,
      biome TEXT NOT NULL,
      world_x INTEGER NOT NULL,
      world_z INTEGER NOT NULL,
      avg_rating REAL,
      rating_count INTEGER NOT NULL DEFAULT 0,
      trusted_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (plot_x, plot_z)
    );
    CREATE INDEX idx_creative_plots_owner ON creative_plots(owner_uuid);
    INSERT INTO creative_plots VALUES
      (1, 2, 'u', 'Owner', NULL, NULL, 'plains', 16, 32, NULL, 0, 0);
  `);

  initializeSchema(db);
  initializeSchema(db);

  const columns = db
    .query<{ name: string; notnull: number }, []>(
      "PRAGMA table_info(creative_plots)",
    )
    .all();
  expect(columns.find((column) => column.name === "biome")?.notnull).toBe(0);
  db.run(
    "INSERT INTO creative_plots (plot_x, plot_z, owner_uuid, owner_name, biome, world_x, world_z) VALUES (3, 4, 'u', 'Owner', NULL, 48, 64)",
  );
  expect(
    db
      .query<{ biome: string | null }, []>(
        "SELECT biome FROM creative_plots ORDER BY plot_x",
      )
      .all(),
  ).toEqual([{ biome: "plains" }, { biome: null }]);
  expect(
    db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE name = 'creative_plots_biome_notnull'",
      )
      .all(),
  ).toEqual([]);
  db.close();
});

test("adds kick cause and context to legacy connection_bounces and keeps old-shape bounces", () => {
  const db = new Database(":memory:");
  db.run(`
    CREATE TABLE connection_bounces (
      event_id TEXT PRIMARY KEY,
      occurred_at TEXT NOT NULL,
      player_uuid TEXT,
      player_name TEXT NOT NULL,
      category TEXT NOT NULL,
      reason TEXT NOT NULL,
      join_address TEXT
    );
  `);
  initializeSchema(db);
  initializeSchema(db);

  const context = {
    platform: "bedrock",
    clientVersion: "26.3",
    clientBrand: "Geyser",
    pingMs: 87,
    world: "map2",
    x: 325.5,
    y: 70.12,
    z: 512.25,
    lastTeleport:
      "PLUGIN world 0.0 64.0 0.0 -> map2 325.5 64.0 512.5 1200ms ago",
    evidence: "damage=ENTITY_EXPLOSION 12.0 400ms ago",
  } as const;
  ingestBatchInTransaction(db, {
    schemaVersion: 3,
    batchId: "abababab-abab-4000-8000-000000000001",
    serverName: "The Storm",
    sentAt: "2026-12-16T19:06:00Z",
    events: [
      {
        type: "connection_bounce",
        eventId: "abababab-abab-4000-8000-000000000002",
        occurredAt: "2026-12-16T19:05:01Z",
        playerUuid: null,
        playerName: "Kicked",
        category: "kicked",
        reason: "Flying is not enabled on this server",
        joinAddress: null,
        kickCause: "FLYING_PLAYER",
        context,
      },
      {
        type: "connection_bounce",
        eventId: "abababab-abab-4000-8000-000000000003",
        occurredAt: "2026-12-16T19:05:02Z",
        playerUuid: null,
        playerName: "Legacy",
        category: "full",
        reason: "Server full",
        joinAddress: "ts-mc.net",
      },
    ],
    playerSnapshots: [],
    serverSnapshot: null,
    domainSnapshots: null,
  });

  const rows = db
    .query<
      {
        player_name: string;
        kick_cause: string | null;
        context_json: string | null;
      },
      []
    >(
      "SELECT player_name, kick_cause, context_json FROM connection_bounces ORDER BY occurred_at",
    )
    .all();
  expect(rows).toEqual([
    {
      player_name: "Kicked",
      kick_cause: "FLYING_PLAYER",
      context_json: JSON.stringify(context),
    },
    { player_name: "Legacy", kick_cause: null, context_json: null },
  ]);
  db.close();
});

test("seasonal domain snapshot is optional for backward compatibility and persists with skin hashes", () => {
  const store = StormStatsStore.open(":memory:");
  try {
    expect(store.getSeasonalOverview(FIXED_NOW).snapshot).toBeNull();

    // Older plugin snapshot omitting `seasonal` parses and ingests cleanly.
    const legacyBatch = IngestBatchSchema.parse({
      schemaVersion: 3,
      batchId: "cdcdcdcd-cdcd-4000-8000-000000000001",
      serverName: "The Storm",
      sentAt: "2026-12-01T12:00:00Z",
      events: [],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: {
        capturedAt: "2026-12-01T12:00:00Z",
        shopMarket: null,
        creativePlots: [],
        stargateNetworks: [],
        rwfBots: [],
        rwfMaps: [],
      },
    });
    store.ingestBatch(legacyBatch);
    expect(store.getSeasonalOverview(FIXED_NOW).snapshot).toBeNull();

    const playerUuid = "12345678-1234-4123-8123-1234567890ab";
    const seasonalBatch = IngestBatchSchema.parse({
      schemaVersion: 3,
      batchId: "cdcdcdcd-cdcd-4000-8000-000000000002",
      serverName: "The Storm",
      sentAt: "2026-12-02T12:00:00Z",
      events: [],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: {
        capturedAt: "2026-12-02T12:00:00Z",
        shopMarket: null,
        creativePlots: [],
        stargateNetworks: [],
        rwfBots: [],
        rwfMaps: [],
        seasonal: {
          timeZone: "America/Los_Angeles",
          activeEvents: [
            {
              id: "winterfest",
              title: "Winterfest",
              theme: "snowfall",
              currency: "snowflakes",
              firstDay: "2026-12-01",
              lastDay: "2026-12-31",
              inGracePeriod: true,
              activities: [
                {
                  id: "goal-1",
                  name: "Snowball Drive",
                  kind: "goal",
                  total: 1200,
                  target: 5000,
                  participants: 6,
                  leaders: [{ uuid: playerUuid, name: "Alice", value: 450 }],
                },
              ],
            },
          ],
          upcomingEvents: [
            {
              id: "spring-bloom",
              title: "Spring Bloom",
              firstDay: "2027-03-20",
              lastDay: "2027-04-05",
            },
          ],
        },
      },
    });
    store.ingestBatch(seasonalBatch);

    const overview = SeasonalOverviewResponseSchema.parse(
      store.getSeasonalOverview(FIXED_NOW),
    );
    expect(overview.snapshot?.capturedAt).toBe("2026-12-02T12:00:00.000Z");
    expect(overview.snapshot?.activeEvents[0]?.inGracePeriod).toBe(true);
    expect(
      overview.snapshot?.activeEvents[0]?.activities[0]?.leaders[0],
    ).toEqual({
      uuid: playerUuid,
      name: "Alice",
      value: 450,
      skinHash: null,
    });
    expect(overview.snapshot?.upcomingEvents[0]?.id).toBe("spring-bloom");
  } finally {
    store.close();
  }
});
