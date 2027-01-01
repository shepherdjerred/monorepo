package com.shepherdjerred.thestorm.stats.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.stats.app.PlayerJourney;
import com.shepherdjerred.thestorm.stats.app.PlayerSnapshotAssembler;
import com.shepherdjerred.thestorm.stats.app.StatsAnalyticsPorts;
import com.shepherdjerred.thestorm.stats.app.StatsConfig;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsStore;
import com.shepherdjerred.thestorm.stats.app.StatsTransport;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import com.shepherdjerred.thestorm.stats.app.StatsWrite;
import com.shepherdjerred.thestorm.stats.app.VanillaPlayerData;
import com.shepherdjerred.thestorm.stats.domain.BounceCategory;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier.CombatActor;
import com.shepherdjerred.thestorm.stats.domain.CombatClassifier.SurvivalContext;
import com.shepherdjerred.thestorm.stats.domain.EndReason;
import com.shepherdjerred.thestorm.stats.domain.GameModeBucket;
import com.shepherdjerred.thestorm.stats.domain.Platform;
import com.shepherdjerred.thestorm.stats.domain.SessionLedger;
import com.shepherdjerred.thestorm.stats.domain.WorldBucket;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicReference;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.json.JsonMapper;

final class JooqStatsStoreTest {

  private static final UUID ALICE = UUID.fromString("11111111-1111-4111-8111-111111111111");
  private static final UUID BOB = UUID.fromString("22222222-2222-4222-8222-222222222222");
  private static final String SKIN_A = "a".repeat(64);
  private static final String SKIN_B = "b".repeat(64);
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final StatsConfig CONFIG =
      new StatsConfig(
          "The Storm",
          "https://ts-mc.net",
          "STORM_STATS_INGEST_URL",
          "STORM_STATS_INGEST_TOKEN",
          15,
          60);

  @TempDir Path tempDir;

  private StormDatabase database;

  @BeforeEach
  void openDatabase() {
    database = StormDatabase.open(tempDir.resolve("stats-test.db"));
    database.migrate("stats", JooqStatsStore.class.getClassLoader());
  }

  @AfterEach
  void closeDatabase() {
    database.close();
  }

  @Test
  void savesPrivacyIdempotentlyAndClearsItOnPlayerReset() {
    var store = new JooqStatsStore(database);
    assertThat(store.hideOnLiveMap(ALICE, true).join()).isTrue();
    assertThat(store.hideOnLiveMap(ALICE, true).join()).isTrue();
    assertThat(store.hideOnLiveMap(BOB, true).join()).isTrue();
    assertThat(store.hiddenOnLiveMap().join()).containsExactlyInAnyOrder(ALICE, BOB);
    assertThat(store.hideOnLiveMap(ALICE, false).join()).isFalse();
    assertThat(store.hiddenOnLiveMap().join()).containsExactly(BOB);
    store.resetPlayer(BOB, Instant.parse("2026-01-01T00:00:00Z")).join();
    assertThat(store.hiddenOnLiveMap().join()).isEmpty();
  }

  @Test
  void resetRecordsSourceHighWaterInsteadOfEventTimestamp() {
    var store = new JooqStatsStore(database);
    database
        .write(dsl -> {
          dsl.execute(
              """
              INSERT INTO stats_mining_sample
              (event_id, player_uuid, player_name, world, started_at, ended_at,
               diamond_ore, other_blocks, active_ms, placed_ore_excluded)
              VALUES (?, ?, 'Alice', 'world', '2026-01-02T00:00:00Z',
                      '2026-01-02T00:00:00Z', 1, 0, 0, 0)
              """,
              UUID.randomUUID().toString(),
              ALICE.toString());
          return true;
        })
        .join();
    store.resetPlayer(ALICE, Instant.parse("2026-01-01T00:00:00Z")).join();
    var reset =
        database
            .read(dsl ->
                dsl.fetch(
                        "SELECT source_sequence FROM stats_mining_reset WHERE player = ?",
                        ALICE.toString())
                    .getFirst())
            .join();
    assertThat(reset.get("source_sequence", Long.class)).isEqualTo(1L);
  }

  @Test
  void queuesTimeoutEvidenceWithTheMatchingSessionEnd() {
    var clock = new AtomicReference<>(Instant.parse("2026-12-28T19:00:00Z"));
    var store = new JooqStatsStore(database);
    var transport = mock(StatsTransport.class);
    when(transport.supportsConnectionDiagnostics())
        .thenReturn(CompletableFuture.completedFuture(true));
    try (var service =
        new StatsService(
            new StatsService.Dependencies(
                CONFIG, store, transport, () -> CompletableFuture.completedFuture(true)),
            new StatsService.Clocks(
                clock::get, UUID::randomUUID, LoggerFactory.getLogger(JooqStatsStoreTest.class)))) {
      var connections = service.enableConnectionDiagnostics();
      service.negotiateConnectionDiagnostics();
      service.playerJoined(
          new SessionLedger.JoinInput(
              ALICE,
              "Alice",
              clock.get(),
              Platform.JAVA,
              "26.3",
              "vanilla",
              null,
              WorldBucket.FRONTIER,
              GameModeBucket.SURVIVAL,
              false,
              null,
              null));
      var trace = java.util.Objects.requireNonNull(connections.trace(ALICE));
      trace.sent(8, false, 42L);
      clock.set(clock.get().plusSeconds(30));
      service.playerLeft(ALICE, EndReason.TIMEOUT, null);
      var events =
          store.pendingEvents(20).join().stream()
              .map(row -> JSON.readTree(row.eventJson()))
              .toList();
      var report = events.getLast();
      assertThat(report.required("type").asString()).isEqualTo("connection_diagnostic");
      var ended = events.get(events.size() - 2);
      assertThat(ended.required("type").asString()).isEqualTo("session_ended");
      assertThat(report.required("sessionId")).isEqualTo(ended.required("sessionId"));
      var last = report.required("samples").required(30);
      assertThat(last.required("oldestPendingMs").asLong()).isEqualTo(30_000);
      assertThat(last.required("lastRttMs").isNull()).isTrue();
    }
  }

  @Test
  void persistsSummariesPreservesFirstSeenRecoversInterruptedAndResetsPlayer() throws Exception {
    var clock = new AtomicReference<>(Instant.parse("2026-11-22T12:00:00Z"));
    var store = new JooqStatsStore(database);
    var service =
        new StatsService(
            new StatsService.Dependencies(
                CONFIG, store, null, () -> CompletableFuture.completedFuture(true)),
            new StatsService.Clocks(
                clock::get, UUID::randomUUID, LoggerFactory.getLogger(JooqStatsStoreTest.class)));

    var firstJoin = clock.get();
    service.playerJoined(
        new SessionLedger.JoinInput(
            ALICE,
            "Alice",
            firstJoin,
            Platform.JAVA,
            "26.3",
            "vanilla",
            "ts-mc.net:25565",
            WorldBucket.WORLD,
            GameModeBucket.SURVIVAL,
            false,
            "US",
            "United States"));

    clock.set(firstJoin.plusSeconds(60));
    service.checkpointPlayer(
        ALICE,
        new SessionLedger.StateSample(
            clock.get(), WorldBucket.WORLD, GameModeBucket.SURVIVAL, false, 35));

    CombatClassifier.pvp(
            new CombatActor(ALICE, "Alice"),
            new CombatActor(BOB, "Bob"),
            "DIAMOND_SWORD",
            new SurvivalContext(WorldBucket.WORLD, false))
        .ifPresent(service::recordCombat);
    CombatClassifier.pveKill(
            new CombatActor(ALICE, "Alice"),
            "ZOMBIE",
            "DIAMOND_SWORD",
            new SurvivalContext(WorldBucket.WORLD, false))
        .ifPresent(service::recordCombat);

    clock.set(firstJoin.plusSeconds(120));
    service.playerLeft(ALICE, EndReason.DISCONNECT, 45);

    // Second session later that day — left open before simulated crash!
    clock.set(firstJoin.plusSeconds(3600));
    service.playerJoined(
        new SessionLedger.JoinInput(
            ALICE,
            "AliceRenamed",
            clock.get(),
            Platform.JAVA,
            "26.3",
            "vanilla",
            "ts-mc.net",
            WorldBucket.SKYLANDS,
            GameModeBucket.SURVIVAL,
            false,
            "AU",
            "Australia"));

    var aliceSummary = store.findPlayer("alicerenamed").get().orElseThrow();
    assertThat(aliceSummary.playerUuid()).isEqualTo(ALICE);
    assertThat(aliceSummary.firstSeenAt()).isEqualTo(firstJoin);
    assertThat(aliceSummary.lastSeenAt()).isEqualTo(firstJoin.plusSeconds(3600));
    assertThat(aliceSummary.connectedMs()).isEqualTo(120_000L);
    assertThat(aliceSummary.activeMs()).isEqualTo(120_000L);
    assertThat(aliceSummary.sessionsCount()).isEqualTo(2);
    assertThat(aliceSummary.pvpKills()).isEqualTo(1);
    assertThat(aliceSummary.mobKills()).isEqualTo(1);

    var bobSummary = store.findPlayer(BOB.toString()).get().orElseThrow();
    assertThat(bobSummary.pvpDeaths()).isEqualTo(1);
    assertThat(store.countPlayers().get()).isEqualTo(2);

    // Recover open session on next boot -> emits interrupted session_ended
    int recovered = store.recoverInterrupted(firstJoin.plusSeconds(3700), UUID::randomUUID).get();
    assertThat(recovered).isEqualTo(1);

    var pending = store.pendingEvents(50).get();
    assertThat(pending).hasSize(8);

    // Verify second session_started preserved original firstSeenAt and country fields!
    var firstStartJson = JSON.readTree(pending.getFirst().eventJson());
    assertThat(firstStartJson.required("countryCode").asString()).isEqualTo("US");
    assertThat(firstStartJson.required("countryName").asString()).isEqualTo("United States");

    var secondStartJson = JSON.readTree(pending.get(6).eventJson());
    assertThat(secondStartJson.required("type").asString()).isEqualTo("session_started");
    assertThat(secondStartJson.required("firstSeenAt").asString()).isEqualTo(firstJoin.toString());
    assertThat(secondStartJson.required("countryCode").asString()).isEqualTo("AU");
    assertThat(secondStartJson.required("countryName").asString()).isEqualTo("Australia");

    var recoveredEndJson = JSON.readTree(pending.get(7).eventJson());
    assertThat(recoveredEndJson.required("type").asString()).isEqualTo("session_ended");
    assertThat(recoveredEndJson.required("endReason").asString()).isEqualTo("interrupted");

    // Reset Alice -> deletes stats_player and stats_open_session
    service.resetPlayer(ALICE).get();
    assertThat(store.findPlayer(ALICE.toString()).get()).isEmpty();
    assertThat(store.countPlayers().get()).isEqualTo(1);
  }

  @Test
  void recordsCountersMilestonesKnownNamesAndClearsOnReset() throws Exception {
    var store = new JooqStatsStore(database);
    var t0 = Instant.parse("2026-11-22T12:00:00Z");

    store
        .save(
            new StatsWrite(
                List.of(
                    new StatsWrite.PlayerDelta(ALICE, "Alice", t0.toEpochMilli(), 0, 0, 1, 0, 0, 0),
                    new StatsWrite.PlayerDelta(
                        BOB, "Bob", t0.plusSeconds(10).toEpochMilli(), 0, 0, 1, 0, 0, 0)),
                null,
                null,
                List.of()))
        .get();

    store.recordSpellCast(ALICE, "blink").get();
    store.recordSpellCast(ALICE, "blink").get();
    store.recordSpellCast(ALICE, "geyser").get();
    store.recordHighestMobLevel(ALICE, 25).get();
    store.recordHighestMobLevel(ALICE, 10).get(); // must not decrease
    store.recordHighestMobLevel(ALICE, 42).get();
    store.recordHighestStormTier(ALICE, 2).get();
    store.recordHighestStormTier(ALICE, 1).get(); // must not decrease
    store.recordHighestStormTier(ALICE, 4).get();
    store.recordArenaRun(ALICE, false).get();
    store.recordArenaRun(ALICE, true).get();

    var counters = store.readPlayerCounters(ALICE).get();
    assertThat(counters.spellCasts()).containsEntry("blink", 2).containsEntry("geyser", 1);
    assertThat(counters.highestMobLevel()).isEqualTo(42);
    assertThat(counters.highestStormTier()).isEqualTo(4);
    assertThat(counters.arenaRuns()).isEqualTo(2);
    assertThat(counters.arenaVictories()).isEqualTo(1);

    assertThat(store.readPlayerCounters(BOB).get())
        .isEqualTo(com.shepherdjerred.thestorm.stats.app.StatsStore.PlayerCounters.EMPTY);

    var names = store.knownPlayerNames().get();
    assertThat(names).containsEntry(ALICE, "Alice").containsEntry(BOB, "Bob");

    store.resetPlayer(ALICE, Instant.parse("2026-11-22T12:00:00Z")).get();
    assertThat(store.readPlayerCounters(ALICE).get())
        .isEqualTo(com.shepherdjerred.thestorm.stats.app.StatsStore.PlayerCounters.EMPTY);
    assertThat(store.knownPlayerNames().get()).doesNotContainKey(ALICE).containsEntry(BOB, "Bob");
  }

  @Test
  void keepsTheFirstSpawnDepartureAndEmitsItOnSnapshots() throws Exception {
    var store = new JooqStatsStore(database);
    var tracked = Instant.parse("2026-12-01T10:00:00Z");
    var departed = tracked.plusSeconds(90);

    assertThat(store.beginJourney(ALICE, tracked).get()).isEqualTo(new StatsStore.Journey(null));
    store.recordLeftSpawn(ALICE, departed).get();
    store.recordLeftSpawn(ALICE, departed.plusSeconds(3600)).get();
    assertThat(store.beginJourney(ALICE, departed.plusSeconds(7200)).get())
        .isEqualTo(new StatsStore.Journey(departed));
    assertThat(store.readJourney(ALICE).get()).contains(new StatsStore.Journey(departed));
    assertThat(store.readJourney(BOB).get()).isEmpty();

    var assembler =
        new PlayerSnapshotAssembler(
            StatsAnalyticsPorts.discover(new Services()),
            store,
            new PlayerSnapshotAssembler.SavedPlayerSources(
                VanillaPlayerData.empty(),
                uuid ->
                    CompletableFuture.completedFuture(
                        uuid.equals(ALICE)
                            ? Optional.of(Instant.parse("2025-10-01T08:00:00Z"))
                            : Optional.empty())),
            LoggerFactory.getLogger(JooqStatsStoreTest.class));
    var context =
        new PlayerSnapshotAssembler.OfflineContext(departed.plusSeconds(60), Set.of(), Map.of());
    var aliceSnapshot = assembler.assembleOffline(ALICE, "Alice", context).get();
    assertThat(aliceSnapshot.journey()).isEqualTo(new PlayerJourney("2026-12-01T10:01:30Z"));
    assertThat(aliceSnapshot.resources()).isNull();
    assertThat(aliceSnapshot.firstPlayedAt()).isEqualTo("2025-10-01T08:00:00Z");
    var untracked = assembler.assembleOffline(BOB, "Bob", context).get();
    assertThat(untracked.journey()).isNull();
    assertThat(untracked.firstPlayedAt()).isNull();

    store.resetPlayer(ALICE, Instant.parse("2026-11-22T12:00:00Z")).get();
    assertThat(store.readJourney(ALICE).get()).isEmpty();
  }

  @Test
  void persistsTheLastKnownSkinAndEmitsItOnOfflineSnapshots() throws Exception {
    var store = new JooqStatsStore(database);
    var assembler =
        new PlayerSnapshotAssembler(
            StatsAnalyticsPorts.discover(new Services()),
            store,
            PlayerSnapshotAssembler.SavedPlayerSources.none(),
            LoggerFactory.getLogger(JooqStatsStoreTest.class));
    var seenAt = Instant.parse("2026-12-01T10:00:00Z");
    var offline = new PlayerSnapshotAssembler.OfflineContext(seenAt, Set.of(), Map.of());
    assertThat(store.readSkin(ALICE).get()).isEqualTo(StatsStore.Skin.UNKNOWN);
    assertThat(assembler.assembleOffline(ALICE, "Alice", offline).get().skinTextureHash()).isNull();

    // An online snapshot reports the live hash and stores it.
    var online = assembler.assembleOnline(live(seenAt, SKIN_A)).get();
    assertThat(online.skinTextureHash()).isEqualTo(SKIN_A);
    assertThat(store.readSkin(ALICE).get()).isEqualTo(new StatsStore.Skin(SKIN_A, null));
    assertThat(assembler.assembleOffline(ALICE, "Alice", offline).get().skinTextureHash())
        .isEqualTo(SKIN_A);

    // A changed live hash replaces it; observing no skin clears it.
    assembler.assembleOnline(live(seenAt, SKIN_B)).get();
    assertThat(store.readSkin(ALICE).get().textureHash()).isEqualTo(SKIN_B);
    assembler.assembleOnline(live(seenAt, null)).get();
    assertThat(store.readSkin(ALICE).get().textureHash()).isNull();

    // A lookup keeps what a live profile reported when it finds nothing, and records the attempt.
    store.recordSkinTextureHash(ALICE, SKIN_A).get();
    var attempted = seenAt.plusSeconds(60);
    store.recordSkinLookup(ALICE, null, attempted).get();
    assertThat(store.readSkin(ALICE).get()).isEqualTo(new StatsStore.Skin(SKIN_A, attempted));
    store.recordSkinLookup(ALICE, SKIN_B, attempted.plusSeconds(1)).get();
    assertThat(store.readSkin(ALICE).get())
        .isEqualTo(new StatsStore.Skin(SKIN_B, attempted.plusSeconds(1)));
    // A live observation keeps the recorded attempt.
    store.recordSkinTextureHash(ALICE, SKIN_A).get();
    assertThat(store.readSkin(ALICE).get())
        .isEqualTo(new StatsStore.Skin(SKIN_A, attempted.plusSeconds(1)));

    store.recordSkinLookup(BOB, null, attempted).get();
    assertThat(store.readSkins().get())
        .containsEntry(ALICE, new StatsStore.Skin(SKIN_A, attempted.plusSeconds(1)))
        .containsEntry(BOB, new StatsStore.Skin(null, attempted));

    store.resetPlayer(ALICE, Instant.parse("2026-11-22T12:00:00Z")).get();
    assertThat(store.readSkin(ALICE).get()).isEqualTo(StatsStore.Skin.UNKNOWN);
    assertThat(store.readSkins().get()).containsOnlyKeys(BOB);
  }

  private static PlayerSnapshotAssembler.LiveCapture live(
      Instant at, @Nullable String skinTextureHash) {
    return new PlayerSnapshotAssembler.LiveCapture(
        ALICE,
        "Alice",
        at,
        null,
        "default",
        PlayerSnapshotAssembler.TownAffiliation.NONE,
        null,
        null,
        0,
        null,
        null,
        null,
        skinTextureHash);
  }

  @Test
  void trimsOutboxToConfiguredCap() throws Exception {
    var store = new JooqStatsStore(database, 3);
    var t0 = Instant.parse("2026-11-22T12:00:00Z");

    for (int i = 0; i < 5; i++) {
      var id = UUID.randomUUID();
      var bounce =
          new StatsWire.ConnectionBounceEvent(
              "connection_bounce",
              id.toString(),
              t0.plusSeconds(i).toString(),
              null,
              "Player" + i,
              BounceCategory.MAINTENANCE.wire(),
              "reason-" + i,
              null,
              null,
              null);
      store
          .save(
              new StatsWrite(
                  List.of(),
                  null,
                  null,
                  List.of(new StatsWrite.OutboxDraft.Ready(id, t0.plusSeconds(i), bounce))))
          .get();
    }

    var remaining = store.pendingEvents(10).get();
    assertThat(remaining).hasSize(3);
    assertThat(JSON.readTree(remaining.getFirst().eventJson()).required("playerName").asString())
        .isEqualTo("Player2");
    assertThat(JSON.readTree(remaining.getLast().eventJson()).required("playerName").asString())
        .isEqualTo("Player4");
  }
}
