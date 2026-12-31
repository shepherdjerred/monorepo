package com.shepherdjerred.thestorm.stats;

import com.shepherdjerred.thestorm.stats.app.GameCounterWire;
import com.shepherdjerred.thestorm.stats.app.GateWire;
import com.shepherdjerred.thestorm.stats.app.PlayerJourney;
import com.shepherdjerred.thestorm.stats.app.SeasonalWire;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Snapshot batches that exercise every snapshot field, once populated and once with each nullable
 * field null. Their JSON is the shared fixture {@code storm-stats/contracts/ingest-samples.json},
 * which storm-stats validates against its Zod schemas, so a type drift on either side fails a test.
 */
final class IngestSampleBatches {

  static final String AT = "2026-12-09T12:00:00Z";
  private static final String SKIN_TEXTURE_HASH =
      "1a4af718455d4aab528e7a61f86fa25e6a369d1768dcb13f7df319a713eb810b";
  static final String ALICE = "6f1c2a4e-1b2d-4c3e-8f4a-5b6c7d8e9f01";
  static final String BOB = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";

  private IngestSampleBatches() {}

  static Map<String, StatsWire.IngestBatch> all() {
    return Map.of("populated", populated(), "sparse", sparse());
  }

  private static List<Object> events() {
    return List.of(
        new StatsWire.ArenaRunCompletedEvent(
            "arena_run_completed",
            ALICE,
            AT,
            BOB,
            "colosseum",
            "classic",
            AT,
            AT,
            15,
            true,
            0,
            List.of(),
            null),
        new StatsWire.WorldChangeEvent(
            "world_change",
            BOB,
            AT,
            ALICE,
            "Alice",
            "world_nether",
            "world",
            "nether_portal",
            null,
            "frontier",
            true,
            "nether_origin_mismatch"),
        protectionDenials(),
        gameCounters(),
        DetailSamples.reset(),
        DetailSamples.towns(),
        DetailSamples.townDays(),
        DetailSamples.specializations(),
        DetailSamples.promotions(),
        DetailSamples.mining(),
        DetailSamples.shops(),
        DetailSamples.calendar(),
        DetailSamples.result(),
        DetailSamples.townVisits(),
        DetailSamples.sharedPlayOptIns(),
        DetailSamples.rwfKills(),
        DetailSamples.itemRecipes(),
        DetailSamples.survivalRun());
  }

  private static StatsWire.IngestBatch populated() {
    return new StatsWire.IngestBatch(
        StatsWire.SCHEMA_VERSION,
        "11111111-2222-4333-8444-555555555555",
        "The Storm",
        AT,
        events(),
        List.of(player(ALICE, "Alice", true)),
        new StatsWire.ServerSnapshot(
            AT,
            List.of(
                new StatsWire.OnlinePlayerSummary(
                    ALICE, "Alice", "survival", "world", false, 42, AT)),
            20,
            1,
            List.of(
                new StatsWire.TownSummarySnapshot(
                    "Rivermouth", 3, 12, "town", 2, 1500L, AT, "Alice", "world", 100, -200, 1, 2)),
            new StatsWire.ServerHealthSnapshot(
                19.9,
                19.8,
                19.7,
                12.5,
                30.1,
                48.0,
                2048,
                8192,
                7,
                1,
                0,
                false,
                false,
                3,
                List.of(
                    new StatsWire.WorldHealthSnapshot(
                        "world", 1, 400, 900, 6000L, true, false, 15, 200, 50)),
                5,
                15,
                200,
                50),
            new StatsWire.EconomySummarySnapshot(
                50_000L,
                12_000L,
                3_000L,
                4,
                List.of(
                    new StatsWire.EconomyFlowSnapshot("2026-12-09", "quest", 900L, 200L, 700L)))),
        new StatsWire.DomainSnapshots(
            AT,
            new StatsWire.ShopMarketSnapshot(
                7,
                4,
                30,
                9_000L,
                List.of(
                    new StatsWire.ShopMarketItem("minecraft:diamond", 5, 20L, 4_000L, 200L, 3, 2)),
                List.of(new StatsWire.ShopMerchant(ALICE, "Alice", 2, 12, 3_500L))),
            List.of(
                new StatsWire.CreativePlotSnapshot(
                    1, 2, ALICE, "Alice", "Tower", "Tall", "minecraft:plains", 64, 128, 4.5, 2, 1)),
            List.of(stargate()),
            List.of(
                new StatsWire.RwfBotSnapshot("brawler", "Brawler", 10, 6, 40, 12, 3, 2, 27.5, 4.1)),
            List.of(new StatsWire.RwfMapSnapshot("dust", 5, 3, 2, 0, 240_000L, 40, 5, 3)),
            sampleSeasonal()));
  }

  static GateWire.Network stargate() {
    return new GateWire.Network(
        new GateWire.NetworkHeader("north", "town", "Alice", "Rivermouth"),
        3,
        List.of(
            new GateWire.Owner(ALICE, 2, "2026-12-20T12:00:00Z"),
            new GateWire.Owner(BOB, 1, null)));
  }

  private static StatsWire.ProtectionDenialsEvent protectionDenials() {
    return new StatsWire.ProtectionDenialsEvent(
        "protection_denials",
        "22222222-3333-4444-8555-666666666666",
        AT,
        "2026-12-09T11:55:00Z",
        List.of(
            new StatsWire.ProtectionDenialRow("break", "claim", "town", 3L),
            new StatsWire.ProtectionDenialRow("pickup", "cancelled", "unknown", 1L)));
  }

  private static GameCounterWire.Event gameCounters() {
    return new GameCounterWire.Event(
        GameCounterWire.TYPE,
        "33333333-4444-4555-8666-777777777777",
        AT,
        new GameCounterWire.Counts(
            "2026-12-09T11:00:00Z",
            List.of(
                new GameCounterWire.Row("launch_tower_flights", "h", "skylands", 4L),
                new GameCounterWire.Row("launch_tower_flights", "other", "skylands", 1L)),
            List.of(new GameCounterWire.Tracked("launch_tower_flights", "2026-12-08T20:15:00Z"))));
  }

  private static SeasonalWire.Snapshot sampleSeasonal() {
    return new SeasonalWire.Snapshot(
        "America/Los_Angeles",
        List.of(
            new SeasonalWire.ActiveEventSnapshot(
                new SeasonalWire.EventHeader("winterfest", "Winterfest", "snowfall", "snowflakes"),
                new SeasonalWire.EventWindow("2026-12-01", "2026-12-31", false),
                List.of(
                    new SeasonalWire.ActivitySnapshot(
                        new SeasonalWire.ActivityHeader("snowball-drive", "Snowball Drive", "goal"),
                        new SeasonalWire.ActivityTotals(3_250L, 5_000L, 14),
                        List.of(new SeasonalWire.Standing(ALICE, "Alice", 620L))),
                    new SeasonalWire.ActivitySnapshot(
                        new SeasonalWire.ActivityHeader("advent-doors", "Advent Calendar", "doors"),
                        new SeasonalWire.ActivityTotals(88L, 24L, 12),
                        List.of(new SeasonalWire.Standing(ALICE, "Alice", 9L))),
                    new SeasonalWire.ActivitySnapshot(
                        new SeasonalWire.ActivityHeader("present-hunt", "Present Hunt", "hunt"),
                        new SeasonalWire.ActivityTotals(54L, 12L, 10),
                        List.of(new SeasonalWire.Standing(ALICE, "Alice", 12L)))))),
        List.of(
            new SeasonalWire.UpcomingEventSnapshot(
                "spring-bloom", "Spring Bloom", "2027-03-20", "2027-04-05")));
  }

  private static StatsWire.IngestBatch sparse() {
    return new StatsWire.IngestBatch(
        StatsWire.SCHEMA_VERSION,
        "66666666-7777-4888-8999-aaaaaaaaaaaa",
        "The Storm",
        AT,
        List.of(
            new StatsWire.WorldChangeEvent(
                "world_change",
                "33333333-4444-4555-8666-777777777777",
                AT,
                BOB,
                "Bob",
                "world",
                "frontier",
                "plugin",
                "travel_hub",
                null,
                false,
                null)),
        List.of(player(ALICE, "Alice", false), bare(BOB, "Bob")),
        new StatsWire.ServerSnapshot(
            AT,
            List.of(
                new StatsWire.OnlinePlayerSummary(
                    BOB, "Bob", "creative", "creative", true, null, AT)),
            20,
            1,
            List.of(
                new StatsWire.TownSummarySnapshot(
                    "Old Camp", 1, 1, "camp", 0, 0L, null, null, null, null, null, 0, 0)),
            null,
            null),
        new StatsWire.DomainSnapshots(
            AT,
            null,
            List.of(
                new StatsWire.CreativePlotSnapshot(
                    0, 0, BOB, "Bob", null, null, "minecraft:plains", -47, -47, 0.0, 0, 0)),
            List.of(
                new GateWire.Network(
                    new GateWire.NetworkHeader("wild", "public", null, null), 0, null)),
            List.of(),
            List.of(),
            null));
  }

  /** A player with every nested section; {@code populated} also fills each nullable string. */
  private static StatsWire.PlayerGameplaySnapshot player(
      String uuid, String name, boolean populated) {
    return new StatsWire.PlayerGameplaySnapshot(
        uuid,
        name,
        AT,
        populated ? "Ally" : null,
        "default",
        1_200L,
        300L,
        "Rivermouth",
        "town",
        "owner",
        4,
        18,
        "mining",
        12,
        Map.of("mining", 12, "farming", 4),
        Map.of("warrior", 3),
        5,
        Map.of("colosseum", 7),
        10,
        6,
        4,
        40,
        12,
        progression(populated),
        rwfDetail(),
        new StatsWire.PlayerArenaDetailSnapshot(
            6,
            2,
            1,
            populated ? "archer" : null,
            List.of(
                new StatsWire.SurvivalArenaProgress(
                    "survival", 3, 1_500L, populated ? "round_12" : null))),
        new StatsWire.PlayerVanillaStatsSnapshot(
            5_000L,
            300L,
            2_000L,
            150L,
            900_000L,
            400_000L,
            10_000L,
            50_000L,
            2_000L,
            3_400L,
            1_200L,
            300L,
            72_000L,
            220L,
            Map.of("ender_dragon", 1L, "wither", 0L, "warden", 0L, "elder_guardian", 2L),
            1L,
            40L,
            25L,
            60L,
            300L,
            1_440_000L),
        new StatsWire.PlayerWorldExtrasSnapshot(2, 3, 2, 1, 1, 2, 1, 1),
        new StatsWire.PlayerResources(40L, 120L, 3L, 800L, 2L, 90L, 60L, 45L, 1L, 5L, 12L, 2_400L),
        new PlayerJourney(populated ? AT : null),
        populated ? "2025-10-01T08:00:00Z" : null,
        populated ? SKIN_TEXTURE_HASH : null);
  }

  /** A player with only the required fields: every nullable section and value is null. */
  private static StatsWire.PlayerGameplaySnapshot bare(String uuid, String name) {
    return new StatsWire.PlayerGameplaySnapshot(
        uuid, name, AT, null, "default", 0L, 0L, null, null, null, 0, 0, null, 0, Map.of(), null,
        null, Map.of(), 0, 0, 0, 0, 0, null, null, null, null, null, null, null, null, null);
  }

  private static StatsWire.PlayerProgressionSnapshot progression(boolean populated) {
    @Nullable String primaryTrack = populated ? "warrior" : null;
    return new StatsWire.PlayerProgressionSnapshot(
        Map.of("mining", 1_200L),
        primaryTrack,
        2,
        true,
        populated,
        45L,
        2,
        Map.of("guild", 10L, "outlaws", -5L),
        3,
        1,
        25,
        4,
        2,
        Map.of("fireball", 20, "heal", 5),
        6,
        30,
        Map.of("story", 4, "adventure", 2),
        17);
  }

  private static StatsWire.PlayerRwfDetailSnapshot rwfDetail() {
    return new StatsWire.PlayerRwfDetailSnapshot(
        8,
        1,
        2,
        4,
        6,
        3_600_000L,
        3,
        2,
        1,
        1,
        1_500L,
        120,
        60,
        3,
        List.of(new StatsWire.PlayerRwfKit("trooper", 5, 3, 2, 20, 4, 6, 5, 1_800_000L)),
        List.of(new StatsWire.PlayerBotBond("brawler", "Brawler", 2, 40, 6, 4, 2, 1, 3)));
  }

  /** A world row with today's simulation ceilings, for the health key-order check. */
  static StatsWire.WorldHealthSnapshot populatedWorld() {
    return new StatsWire.WorldHealthSnapshot(
        "world", 3, 250, 420, 6000L, false, false, 15, 200, 50);
  }

  /** A server health row at simulation level 5, for the health key-order check. */
  static StatsWire.ServerHealthSnapshot populatedServer(StatsWire.WorldHealthSnapshot world) {
    return new StatsWire.ServerHealthSnapshot(
        20.0,
        20.0,
        19.9,
        12.5,
        22.0,
        35.0,
        1024,
        4096,
        4,
        1,
        1,
        false,
        false,
        3,
        List.of(world),
        5,
        15,
        200,
        50);
  }
}
