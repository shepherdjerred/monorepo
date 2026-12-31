package com.shepherdjerred.thestorm.stats;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import com.shepherdjerred.thestorm.core.world.TravelRoute;
import com.shepherdjerred.thestorm.stats.app.ConnectionWire;
import com.shepherdjerred.thestorm.stats.app.GameCounterWire;
import com.shepherdjerred.thestorm.stats.app.InsightsWire;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.domain.AdvancementNamespace;
import com.shepherdjerred.thestorm.stats.domain.AdvancementTab;
import com.shepherdjerred.thestorm.stats.domain.ArenaRunMode;
import com.shepherdjerred.thestorm.stats.domain.BounceCategory;
import com.shepherdjerred.thestorm.stats.domain.CombatKind;
import com.shepherdjerred.thestorm.stats.domain.EndReason;
import com.shepherdjerred.thestorm.stats.domain.GameModeBucket;
import com.shepherdjerred.thestorm.stats.domain.Platform;
import com.shepherdjerred.thestorm.stats.domain.ShardOutcome;
import com.shepherdjerred.thestorm.stats.domain.TownKind;
import com.shepherdjerred.thestorm.stats.domain.WorldBucket;
import com.shepherdjerred.thestorm.stats.domain.WorldChangeAnomaly;
import com.shepherdjerred.thestorm.stats.domain.WorldChangeCause;
import java.io.IOException;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.function.Function;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Verifies 1-to-1 wire parity with {@code packages/storm-stats/contracts/ingest-v1.json}. */
final class IngestContractTest {

  private static final JsonMapper JSON = JsonMapper.builder().build();

  @Test
  void wireEnumsLimitsAndRecordsMatchCanonicalContract() throws IOException {
    var contract = IngestFixtures.readContract(JSON);

    assertThat(StatsWire.SCHEMA_VERSION).isEqualTo(contract.required("schemaVersion").asInt());
    assertThat(StatsWire.MAX_EVENTS_PER_BATCH)
        .isEqualTo(contract.required("maxEventsPerBatch").asInt());
    assertThat(StatsWire.MAX_PLAYER_SNAPSHOTS_PER_BATCH)
        .isEqualTo(contract.required("maxPlayerSnapshotsPerBatch").asInt());

    assertThat(Arrays.stream(Platform.values()).map(Platform::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("platforms")));
    assertThat(Arrays.stream(GameModeBucket.values()).map(GameModeBucket::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("modes")));
    assertThat(Arrays.stream(WorldBucket.values()).map(WorldBucket::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("worlds")));
    assertThat(Arrays.stream(CombatKind.values()).map(CombatKind::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("combatKinds")));
    assertThat(Arrays.stream(EndReason.values()).map(EndReason::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("endReasons")));
    assertThat(Arrays.stream(BounceCategory.values()).map(BounceCategory::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("bounceCategories")));
    assertThat(Arrays.stream(TownKind.values()).map(TownKind::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("townKinds")));
    assertThat(Arrays.stream(ShardOutcome.values()).map(ShardOutcome::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("shardOutcomes")));
    assertThat(Arrays.stream(ArenaRunMode.values()).map(ArenaRunMode::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("arenaRunModes")));
    assertThat(
            Arrays.stream(AdvancementNamespace.values()).map(AdvancementNamespace::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("advancementNamespaces")));
    assertThat(Arrays.stream(AdvancementTab.values()).map(AdvancementTab::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("advancementTabs")));

    assertThat(Arrays.stream(WorldChangeCause.values()).map(WorldChangeCause::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("worldChangeCauses")));
    assertThat(Arrays.stream(TravelRoute.values()).map(TravelRoute::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("travelRoutes")));
    assertThat(Arrays.stream(WorldChangeAnomaly.values()).map(WorldChangeAnomaly::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("worldChangeAnomalies")));
    assertThat(
            Arrays.stream(ProtectionDenials.Act.values()).map(ProtectionDenials.Act::wire).toList())
        .containsExactlyElementsOf(stringArray(contract.required("protectionActions")));
    assertThat(
            Arrays.stream(ProtectionDenials.Reason.values())
                .map(ProtectionDenials.Reason::wire)
                .toList())
        .containsExactlyElementsOf(stringArray(contract.required("protectionReasons")));
    assertThat(
            Arrays.stream(ProtectionDenials.Land.values())
                .map(ProtectionDenials.Land::wire)
                .toList())
        .containsExactlyElementsOf(stringArray(contract.required("protectionLands")));
    assertThat(StatsWire.MAX_PROTECTION_DENIAL_ROWS)
        .isEqualTo(contract.required("maxProtectionDenialRows").asInt());
    assertRecordMatches(
        contract.required("protectionDenialFields"), StatsWire.ProtectionDenialRow.class);
    assertRecordMatches(contract.required("batchFields"), StatsWire.IngestBatch.class);
    assertRecordMatches(
        contract.required("playerSnapshotFields"), StatsWire.PlayerGameplaySnapshot.class);
    assertRecordMatches(
        contract.required("playerProgressionFields"), StatsWire.PlayerProgressionSnapshot.class);
    assertRecordMatches(
        contract.required("playerRwfDetailFields"), StatsWire.PlayerRwfDetailSnapshot.class);
    assertRecordMatches(contract.required("playerRwfKitFields"), StatsWire.PlayerRwfKit.class);
    assertRecordMatches(contract.required("playerBotBondFields"), StatsWire.PlayerBotBond.class);
    assertRecordMatches(
        contract.required("playerArenaDetailFields"), StatsWire.PlayerArenaDetailSnapshot.class);
    assertRecordMatches(
        contract.required("survivalArenaProgressFields"), StatsWire.SurvivalArenaProgress.class);
    assertRecordMatches(
        contract.required("playerVanillaStatsFields"), StatsWire.PlayerVanillaStatsSnapshot.class);
    assertRecordMatches(
        contract.required("playerWorldExtrasFields"), StatsWire.PlayerWorldExtrasSnapshot.class);
    assertRecordMatches(contract.required("playerResourceFields"), StatsWire.PlayerResources.class);
    assertRecordMatches(contract.required("playerJourneyFields"), StatsWire.PlayerJourney.class);
    assertRecordMatches(contract.required("serverSnapshotFields"), StatsWire.ServerSnapshot.class);
    assertRecordMatches(
        contract.required("onlinePlayerFields"), StatsWire.OnlinePlayerSummary.class);
    assertRecordMatches(
        contract.required("townSummaryFields"), StatsWire.TownSummarySnapshot.class);
    assertRecordMatches(
        contract.required("serverHealthFields"), StatsWire.ServerHealthSnapshot.class);
    assertRecordMatches(
        contract.required("worldHealthFields"), StatsWire.WorldHealthSnapshot.class);
    assertRecordMatches(
        contract.required("economySummaryFields"), StatsWire.EconomySummarySnapshot.class);
    assertRecordMatches(
        contract.required("economyFlowFields"), StatsWire.EconomyFlowSnapshot.class);
    assertRecordMatches(
        contract.required("domainSnapshotsFields"), StatsWire.DomainSnapshots.class);
    assertRecordMatches(contract.required("shopMarketFields"), StatsWire.ShopMarketSnapshot.class);
    assertRecordMatches(contract.required("shopMarketItemFields"), StatsWire.ShopMarketItem.class);
    assertRecordMatches(contract.required("shopMerchantFields"), StatsWire.ShopMerchant.class);
    assertRecordMatches(
        contract.required("creativePlotFields"), StatsWire.CreativePlotSnapshot.class);
    assertRecordMatches(
        contract.required("stargateNetworkFields"), StatsWire.StargateNetworkSnapshot.class);
    assertRecordMatches(contract.required("rwfBotFields"), StatsWire.RwfBotSnapshot.class);
    assertRecordMatches(contract.required("rwfMapFields"), StatsWire.RwfMapSnapshot.class);
    assertRecordMatches(contract.required("rwfMatchPlayerFields"), StatsWire.RwfMatchPlayer.class);
    assertRecordMatches(
        contract.required("connectionBounceContextFields"), StatsWire.BounceContext.class);
    assertRecordMatches(contract.required("arenaRunPlayerFields"), StatsWire.ArenaRunPlayer.class);

    var eventFields = contract.required("eventFields");
    assertThat(InsightsWire.MAX_FRIEND_PAIRS)
        .isEqualTo(contract.required("maxFriendPairs").asInt());
    assertThat(InsightsWire.MAX_SHOP_TRADES).isEqualTo(contract.required("maxShopTrades").asInt());
    var actions =
        Arrays.stream(ProductAnalytics.Action.values())
            .map(action -> Map.of("feature", action.feature(), "action", action.action()))
            .toList();
    assertThat(JSON.readTree(JSON.writeValueAsString(actions)))
        .isEqualTo(contract.required("featureActions"));
    assertRecordMatches(contract.required("friendPairFields"), InsightsWire.FriendPair.class);
    assertRecordMatches(contract.required("shopTradeFields"), InsightsWire.ShopTrade.class);
    assertRecordMatches(
        eventFields.required("feature_action"), InsightsWire.FeatureActionEvent.class);
    assertRecordMatches(
        eventFields.required("insights_snapshot"), InsightsWire.InsightsSnapshotEvent.class);
    assertRecordMatches(
        eventFields.required("session_started"), StatsWire.SessionStartedEvent.class);
    assertRecordMatches(
        eventFields.required("session_interval"), StatsWire.SessionIntervalEvent.class);
    assertRecordMatches(eventFields.required("session_ended"), StatsWire.SessionEndedEvent.class);
    assertRecordMatches(eventFields.required("combat_event"), StatsWire.CombatWireEvent.class);
    assertRecordMatches(
        eventFields.required("connection_bounce"), StatsWire.ConnectionBounceEvent.class);
    assertRecordMatches(
        eventFields.required("rwf_match_completed"), StatsWire.RwfMatchCompletedEvent.class);
    assertRecordMatches(
        eventFields.required("arena_run_completed"), StatsWire.ArenaRunCompletedEvent.class);
    assertRecordMatches(eventFields.required("shard_upgrade"), StatsWire.ShardUpgradeEvent.class);
    assertRecordMatches(
        eventFields.required("advancement_unlocked"), StatsWire.AdvancementUnlockedEvent.class);
    assertRecordMatches(eventFields.required("staff_evidence"), StatsWire.StaffEvidenceEvent.class);
    assertRecordMatches(
        eventFields.required("staff_moderation"), StatsWire.StaffModerationEvent.class);
    assertRecordMatches(
        eventFields.required("staff_safety_reset"), StatsWire.StaffSafetyResetEvent.class);
    assertRecordMatches(eventFields.required("staff_mining"), StatsWire.StaffMiningEvent.class);
    assertRecordMatches(
        eventFields.required("staff_evidence_chunk"), StatsWire.StaffEvidenceChunkEvent.class);
    assertRecordMatches(
        eventFields.required("staff_moderation_chunk"), StatsWire.StaffModerationChunkEvent.class);
    assertRecordMatches(
        eventFields.required("staff_moderation_reset"), StatsWire.StaffModerationResetEvent.class);
    assertRecordMatches(
        eventFields.required("staff_mining_reset"), StatsWire.StaffMiningResetEvent.class);
    assertRecordMatches(eventFields.required("staff_standing"), StatsWire.StaffStandingEvent.class);
    assertRecordMatches(
        eventFields.required("staff_standing_reset"), StatsWire.StaffStandingResetEvent.class);
    assertRecordMatches(eventFields.required("world_change"), StatsWire.WorldChangeEvent.class);
    assertRecordMatches(
        eventFields.required("protection_denials"), StatsWire.ProtectionDenialsEvent.class);
  }

  /**
   * The serialized samples must equal {@code ingest-samples.json}, which storm-stats parses with
   * its Zod schemas. Field names alone cannot catch a type or nullability drift; this does. After a
   * deliberate wire change, rerun with {@code STORM_STATS_UPDATE_SAMPLES=1} to rewrite the fixture.
   */
  @Test
  void snapshotSamplesMatchSharedFixture() throws IOException {
    var fixturePath = IngestFixtures.resolveContractPath().resolveSibling("ingest-samples.json");
    var rendered =
        JSON.writerWithDefaultPrettyPrinter()
                .writeValueAsString(new TreeMap<>(IngestSampleBatches.all()))
            + "\n";
    if ("1".equals(System.getenv("STORM_STATS_UPDATE_SAMPLES"))) {
      Files.writeString(fixturePath, rendered);
    }
    assertThat(JSON.readTree(rendered))
        .as("%s is stale; rerun with STORM_STATS_UPDATE_SAMPLES=1", fixturePath)
        .isEqualTo(JSON.readTree(Files.readString(fixturePath)));
  }

  @Test
  void serializedJsonPayloadsPreserveExactKeysIncludingNulls() throws IOException {
    var contract = IngestFixtures.readContract(JSON);
    var id = UUID.fromString("11111111-2222-4333-8444-555555555555").toString();
    var ts = "2026-11-22T19:00:00Z";

    var started =
        new StatsWire.SessionStartedEvent(
            "session_started", id, ts, id, id, "Alice", ts, "java", "26.3", null, null, null, null);
    var interval =
        new StatsWire.SessionIntervalEvent(
            "session_interval",
            id,
            ts,
            ts,
            id,
            id,
            "Alice",
            "world",
            "survival",
            60_000L,
            45_000L,
            null);
    var ended =
        new StatsWire.SessionEndedEvent(
            "session_ended",
            id,
            ts,
            id,
            id,
            "Alice",
            ts,
            60_000L,
            45_000L,
            "disconnect",
            null,
            null,
            null);
    var combat =
        new StatsWire.CombatWireEvent(
            "combat_event",
            id,
            ts,
            id,
            "pvp",
            id,
            "Alice",
            id,
            "Bob",
            null,
            "DIAMOND_SWORD",
            "world",
            null);
    var bounce =
        new StatsWire.ConnectionBounceEvent(
            "connection_bounce",
            id,
            ts,
            id,
            "Alice",
            "kicked",
            "Invalid move player packet received",
            null,
            "INVALID_PLAYER_MOVEMENT",
            new StatsWire.BounceContext(
                "java",
                "26.3",
                "fabric",
                92,
                "frontier",
                6780.5,
                64.0,
                -357.25,
                "PLUGIN frontier 6780 64 -357 -> frontier 6760 64 -360 30000ms ago",
                "attack=SHEEP cancelled 40ms ago; channels=fabric,voicechat"));
    var rwfPlayer =
        new StatsWire.RwfMatchPlayer(
            id, "Alice", "red", "trooper", "WIN", 5, 2, 1, 120, 80, 1, 0, 1, 1, 2, 15, 8, 2,
            180_000L, 50L);
    var rwfMatch =
        new StatsWire.RwfMatchCompletedEvent(
            "rwf_match_completed",
            id,
            ts,
            id,
            "dust",
            ts,
            ts,
            240_000L,
            "red",
            "BOMB_EXPLODED",
            2,
            4,
            List.of(rwfPlayer));
    var arenaPlayer = new StatsWire.ArenaRunPlayer(id, "Alice", "knight", 25, 0, 100L, 1, 500L);
    var arenaRun =
        new StatsWire.ArenaRunCompletedEvent(
            "arena_run_completed",
            id,
            ts,
            id,
            "colosseum",
            "classic",
            ts,
            ts,
            20,
            true,
            0,
            List.of(arenaPlayer));
    var shardUpgrade =
        new StatsWire.ShardUpgradeEvent(
            "shard_upgrade", id, ts, id, "Alice", "NETHERITE_SWORD", 2, 3, "upgraded", 4, "world");
    var advancement =
        new StatsWire.AdvancementUnlockedEvent(
            "advancement_unlocked",
            id,
            ts,
            id,
            "Alice",
            "thestorm:a_survival/home",
            "thestorm",
            "a_survival",
            "Spawn set");
    var evidence =
        new StatsWire.StaffEvidenceEvent(
            "staff_evidence",
            id,
            ts,
            1,
            id,
            "Alice",
            "safety",
            "chat",
            "staff",
            "text",
            "allowed",
            "",
            "");
    var moderation =
        new StatsWire.StaffModerationEvent(
            "staff_moderation", id, ts, 1, id, "essentials", "ban", null, "Admin", "reason", null);
    var reset = new StatsWire.StaffSafetyResetEvent("staff_safety_reset", id, ts, 1, id);
    var mining =
        new StatsWire.StaffMiningEvent(
            "staff_mining", id, ts, 1, id, "Alice", "world", ts, 1, 2, 1000, 0);
    var chunk =
        new StatsWire.StaffEvidenceChunkEvent(
            "staff_evidence_chunk", id, ts, 1, id, id, 0, 1, "e30=");
    var moderationChunk =
        new StatsWire.StaffModerationChunkEvent(
            "staff_moderation_chunk",
            id,
            ts,
            1,
            id,
            id,
            "chat",
            null,
            "Admin",
            "mute",
            ts,
            0,
            1,
            "e30=");
    var moderationReset =
        new StatsWire.StaffModerationResetEvent(
            "staff_moderation_reset", id, ts, 1, id, "essentials");
    var miningReset = new StatsWire.StaffMiningResetEvent("staff_mining_reset", id, ts, 1, id);
    var standing =
        new StatsWire.StaffStandingEvent("staff_standing", id, ts, 1, id, false, null, null, null);
    var standingReset =
        new StatsWire.StaffStandingResetEvent("staff_standing_reset", id, ts, 1, id);
    var worldChange =
        new StatsWire.WorldChangeEvent(
            "world_change",
            id,
            ts,
            id,
            "Alice",
            "world",
            "frontier",
            "plugin",
            null,
            null,
            false,
            null);
    var denials =
        new StatsWire.ProtectionDenialsEvent(
            "protection_denials",
            id,
            ts,
            ts,
            List.of(new StatsWire.ProtectionDenialRow("break", "claim", "town", 1L)));
    var feature =
        new InsightsWire.FeatureActionEvent(
            "feature_action", id, ts, new InsightsWire.Interaction(id, "shops", "bought"));
    var insights =
        new InsightsWire.InsightsSnapshotEvent(
            "insights_snapshot", id, ts, new InsightsWire.Snapshot(null, null, false));
    var eventTypes =
        List.of(
            started.type(),
            interval.type(),
            ended.type(),
            combat.type(),
            bounce.type(),
            ConnectionWire.TYPE,
            rwfMatch.type(),
            arenaRun.type(),
            shardUpgrade.type(),
            advancement.type(),
            evidence.type(),
            moderation.type(),
            reset.type(),
            mining.type(),
            chunk.type(),
            moderationChunk.type(),
            moderationReset.type(),
            miningReset.type(),
            standing.type(),
            standingReset.type(),
            worldChange.type(),
            denials.type(),
            feature.type(),
            insights.type(),
            GameCounterWire.TYPE);
    assertThat(eventTypes).containsExactlyElementsOf(stringArray(contract.required("eventTypes")));
    var eventFields = contract.required("eventFields");
    assertJsonKeysMatch(eventFields.required("session_started"), started);
    assertJsonKeysMatch(eventFields.required("session_interval"), interval);
    assertJsonKeysMatch(eventFields.required("session_ended"), ended);
    assertJsonKeysMatch(eventFields.required("combat_event"), combat);
    assertJsonKeysMatch(eventFields.required("connection_bounce"), bounce);
    assertJsonKeysMatch(
        contract.required("connectionBounceContextFields"),
        java.util.Objects.requireNonNull(bounce.context()));
    assertJsonKeysMatch(eventFields.required("rwf_match_completed"), rwfMatch);
    assertJsonKeysMatch(eventFields.required("arena_run_completed"), arenaRun);
    assertJsonKeysMatch(eventFields.required("shard_upgrade"), shardUpgrade);
    assertJsonKeysMatch(eventFields.required("advancement_unlocked"), advancement);
    assertJsonKeysMatch(eventFields.required("staff_evidence"), evidence);
    assertJsonKeysMatch(eventFields.required("staff_moderation"), moderation);
    assertJsonKeysMatch(eventFields.required("staff_safety_reset"), reset);
    assertJsonKeysMatch(eventFields.required("staff_mining"), mining);
    assertJsonKeysMatch(eventFields.required("staff_evidence_chunk"), chunk);
    assertJsonKeysMatch(eventFields.required("staff_moderation_chunk"), moderationChunk);
    assertJsonKeysMatch(eventFields.required("staff_moderation_reset"), moderationReset);
    assertJsonKeysMatch(eventFields.required("staff_mining_reset"), miningReset);
    assertJsonKeysMatch(eventFields.required("staff_standing"), standing);
    assertJsonKeysMatch(eventFields.required("staff_standing_reset"), standingReset);
    assertJsonKeysMatch(eventFields.required("world_change"), worldChange);
    assertJsonKeysMatch(eventFields.required("protection_denials"), denials);
    assertJsonKeysMatch(eventFields.required("feature_action"), feature);
    assertJsonKeysMatch(eventFields.required("insights_snapshot"), insights);
    assertJsonKeysMatch(contract.required("protectionDenialFields"), denials.denials().getFirst());
    assertJsonKeysMatch(contract.required("rwfMatchPlayerFields"), rwfPlayer);
    assertJsonKeysMatch(contract.required("arenaRunPlayerFields"), arenaPlayer);

    var progression =
        new StatsWire.PlayerProgressionSnapshot(
            Map.of("mining", 1200L),
            "governor",
            3,
            true,
            false,
            250L,
            1,
            Map.of("keepers", 40L),
            5,
            2,
            14,
            3,
            2,
            Map.of("blink", 14),
            12,
            28,
            Map.of("a_survival", 6, "vanilla", 28),
            45);
    var rwfKit = new StatsWire.PlayerRwfKit("trooper", 4, 2, 2, 8, 3, 5, 4, 900_000L);
    var botBond = new StatsWire.PlayerBotBond("vex", "Vex", 2, 140, 6, 4, 2, 1, 2);
    var rwfDetail =
        new StatsWire.PlayerRwfDetailSnapshot(
            3,
            1,
            2,
            3,
            4,
            900_000L,
            5,
            2,
            1,
            1,
            400L,
            50,
            25,
            4,
            List.of(rwfKit),
            List.of(botBond));
    var survivalProgress = new StatsWire.SurvivalArenaProgress("survival", 3, 1200L, "round_12");
    var arenaDetail =
        new StatsWire.PlayerArenaDetailSnapshot(5, 2, 3, null, List.of(survivalProgress));
    var vanillaStats =
        new StatsWire.PlayerVanillaStatsSnapshot(
            1000L,
            120L,
            500L,
            200L,
            50_000L,
            25_000L,
            10_000L,
            30_000L,
            5_000L,
            2000L,
            1500L,
            300L,
            12_000L,
            150L,
            Map.of("wither", 2L),
            1L,
            12L,
            8L,
            20L,
            40L,
            72_000L);
    var worldExtras = new StatsWire.PlayerWorldExtrasSnapshot(3, 4, 3, 1, 1, 2, 1, 2);
    var resources =
        new StatsWire.PlayerResources(40L, 64L, 1L, 128L, 2L, 30L, 24L, 12L, 1L, 3L, 5L, 90L);
    var journey = new StatsWire.PlayerJourney(null);
    Function<@Nullable String, StatsWire.PlayerGameplaySnapshot> snapshotWithSkin =
        skin ->
            new StatsWire.PlayerGameplaySnapshot(
                id,
                "Alice",
                ts,
                null,
                "default",
                500L,
                75L,
                null,
                null,
                null,
                0,
                12,
                "mining",
                12,
                Map.of("mining", 12),
                Map.of("governor", 1),
                3,
                Map.of("colosseum", 15),
                4,
                2,
                2,
                8,
                5,
                progression,
                rwfDetail,
                arenaDetail,
                vanillaStats,
                worldExtras,
                resources,
                journey,
                "2025-10-01T08:00:00Z",
                skin);
    var playerSnapshot = snapshotWithSkin.apply("a".repeat(64));
    assertJsonKeysMatch(contract.required("playerSnapshotFields"), playerSnapshot);
    assertThat(
            JSON.readTree(JSON.writeValueAsString(playerSnapshot))
                .required("skinTextureHash")
                .asString())
        .isEqualTo("a".repeat(64));
    var skinless = snapshotWithSkin.apply(null);
    assertJsonKeysMatch(contract.required("playerSnapshotFields"), skinless);
    assertThat(
            JSON.readTree(JSON.writeValueAsString(skinless)).required("skinTextureHash").isNull())
        .isTrue();
    assertJsonKeysMatch(contract.required("playerProgressionFields"), progression);
    assertJsonKeysMatch(contract.required("playerRwfDetailFields"), rwfDetail);
    assertJsonKeysMatch(contract.required("playerRwfKitFields"), rwfKit);
    assertJsonKeysMatch(contract.required("playerBotBondFields"), botBond);
    assertJsonKeysMatch(contract.required("playerArenaDetailFields"), arenaDetail);
    assertJsonKeysMatch(contract.required("survivalArenaProgressFields"), survivalProgress);
    assertJsonKeysMatch(contract.required("playerVanillaStatsFields"), vanillaStats);
    assertJsonKeysMatch(contract.required("playerWorldExtrasFields"), worldExtras);
    assertJsonKeysMatch(contract.required("playerResourceFields"), resources);
    assertJsonKeysMatch(contract.required("playerJourneyFields"), journey);

    var onlinePlayer =
        new StatsWire.OnlinePlayerSummary(id, "Alice", "survival", "world", false, 32, ts);
    var townSummary =
        new StatsWire.TownSummarySnapshot(
            "Spawn", 4, 16, "town", 2, 5000L, ts, "Alice", "world", 100, -50, 1, 2);
    var worldHealth = IngestSampleBatches.populatedWorld();
    var serverHealth = IngestSampleBatches.populatedServer(worldHealth);
    var economyFlow =
        new StatsWire.EconomyFlowSnapshot("2026-11-22", "quest_reward", 500L, 0L, 500L);
    var economySummary =
        new StatsWire.EconomySummarySnapshot(10_000L, 5_000L, 2_000L, 12, List.of(economyFlow));
    var serverSnapshot =
        new StatsWire.ServerSnapshot(
            ts, List.of(onlinePlayer), 100, 1, List.of(townSummary), serverHealth, economySummary);
    assertJsonKeysMatch(contract.required("onlinePlayerFields"), onlinePlayer);
    assertJsonKeysMatch(contract.required("townSummaryFields"), townSummary);
    assertJsonKeysMatch(contract.required("worldHealthFields"), worldHealth);
    assertJsonKeysMatch(contract.required("serverHealthFields"), serverHealth);
    assertJsonKeysMatch(contract.required("economyFlowFields"), economyFlow);
    assertJsonKeysMatch(contract.required("economySummaryFields"), economySummary);
    assertJsonKeysMatch(contract.required("serverSnapshotFields"), serverSnapshot);

    var marketItem = new StatsWire.ShopMarketItem("DIAMOND", 10, 64L, 6400L, 100L, 8, 2);
    var merchant = new StatsWire.ShopMerchant(id, "Alice", 3, 15, 9500L);
    var shopMarket =
        new StatsWire.ShopMarketSnapshot(
            30, 12, 40, 25_000L, List.of(marketItem), List.of(merchant));
    var creativePlot =
        new StatsWire.CreativePlotSnapshot(
            1, -2, id, "Alice", "Citadel", "Castle build", "PLAINS", 128, -256, 4.8, 5, 2);
    var stargate = new StatsWire.StargateNetworkSnapshot("Central", "town", "Alice", "Spawn", 3);
    var rwfBot = new StatsWire.RwfBotSnapshot("vex", "Vex", 20, 11, 45, 38, 6, 4, 26.5, 4.2);
    var rwfMap = new StatsWire.RwfMapSnapshot("dust", 15, 8, 6, 1, 210_000L, 140, 18, 9);
    var domainSnapshots =
        new StatsWire.DomainSnapshots(
            ts,
            shopMarket,
            List.of(creativePlot),
            List.of(stargate),
            List.of(rwfBot),
            List.of(rwfMap),
            null);
    assertJsonKeysMatch(contract.required("shopMarketItemFields"), marketItem);
    assertJsonKeysMatch(contract.required("shopMerchantFields"), merchant);
    assertJsonKeysMatch(contract.required("shopMarketFields"), shopMarket);
    assertJsonKeysMatch(contract.required("creativePlotFields"), creativePlot);
    assertJsonKeysMatch(contract.required("stargateNetworkFields"), stargate);
    assertJsonKeysMatch(contract.required("rwfBotFields"), rwfBot);
    assertJsonKeysMatch(contract.required("rwfMapFields"), rwfMap);
    assertJsonKeysMatch(contract.required("domainSnapshotsFields"), domainSnapshots);

    var batch =
        new StatsWire.IngestBatch(
            StatsWire.SCHEMA_VERSION,
            id,
            "The Storm",
            ts,
            List.of(
                started,
                interval,
                ended,
                combat,
                bounce,
                rwfMatch,
                arenaRun,
                shardUpgrade,
                advancement),
            List.of(playerSnapshot),
            serverSnapshot,
            domainSnapshots);
    assertJsonKeysMatch(contract.required("batchFields"), batch);
  }

  private static void assertRecordMatches(JsonNode expectedNode, Class<? extends Record> type) {
    var actual = IngestFixtures.wireFields(type);
    assertThat(actual).containsExactlyElementsOf(stringArray(expectedNode));
  }

  private static void assertJsonKeysMatch(JsonNode expectedNode, Object instance) {
    var tree = JSON.readTree(JSON.writeValueAsString(instance));
    assertThat(tree.propertyNames()).containsExactlyInAnyOrderElementsOf(stringArray(expectedNode));
  }

  private static List<String> stringArray(JsonNode arrayNode) {
    return arrayNode.valueStream().map(JsonNode::asString).toList();
  }
}
