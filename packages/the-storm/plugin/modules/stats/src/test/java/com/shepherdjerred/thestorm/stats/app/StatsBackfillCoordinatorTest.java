package com.shepherdjerred.thestorm.stats.app;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.RecordedNames.RecordedName;
import com.shepherdjerred.thestorm.creative.app.CreativeStatsRead;
import com.shepherdjerred.thestorm.economy.app.AccountId;
import com.shepherdjerred.thestorm.economy.app.CurrencyId;
import com.shepherdjerred.thestorm.economy.app.EconomyStatsRead;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.returning.app.LegacyNameRead;
import com.shepherdjerred.thestorm.seasonal.app.SeasonalStatsRead;
import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import tools.jackson.databind.json.JsonMapper;

final class StatsBackfillCoordinatorTest {

  private static final Logger LOG = LoggerFactory.getLogger(StatsBackfillCoordinatorTest.class);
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

  @Test
  void chunksOfflinePlayersDeduplicatesByHashAndBackfillsRwfMatchesDeterministically()
      throws Exception {
    var clock = new AtomicReference<>(Instant.parse("2026-11-22T12:00:00Z"));
    var exportedBatches = new ArrayList<StatsWire.IngestBatch>();
    StatsTransport transport =
        new StatsTransport() {
          @Override
          public CompletableFuture<Void> send(StatsWire.IngestBatch batch) {
            exportedBatches.add(batch);
            return CompletableFuture.completedFuture(null);
          }

          @Override
          public void close() {}
        };

    // 55 players -> 3 chunks of 25, 25, 5
    var allPlayers = new LinkedHashSet<UUID>();
    for (int i = 0; i < 55; i++) {
      allPlayers.add(new UUID(0L, 1000L + i));
    }
    var firstPlayer = allPlayers.iterator().next();
    var firstPlayerCrystals = new AtomicLong(500L);

    var services = new Services();
    var wallets = mock(Wallets.class);
    when(wallets.balance(
            any(AccountId.Player.class), org.mockito.ArgumentMatchers.eq(CurrencyId.CRYSTALS)))
        .thenAnswer(inv -> {
          AccountId.Player acc = inv.getArgument(0);
          long amount = acc.uuid().equals(firstPlayer) ? firstPlayerCrystals.get() : 100L;
          return CompletableFuture.completedFuture(Money.crystals(amount));
        });
    when(wallets.balance(
            any(AccountId.Player.class), org.mockito.ArgumentMatchers.eq(CurrencyId.SND_CREDITS)))
        .thenReturn(CompletableFuture.completedFuture(Money.sndCredits(25L)));
    services.provide(Wallets.class, wallets);

    var economyStats = mock(EconomyStatsRead.class);
    when(economyStats.knownPlayers())
        .thenReturn(CompletableFuture.completedFuture(Set.copyOf(allPlayers)));
    var secondPlayer = new UUID(0L, 1001L);
    var thirdPlayer = new UUID(0L, 1002L);
    when(economyStats.recordedNames())
        .thenReturn(
            CompletableFuture.completedFuture(
                List.of(new RecordedName(secondPlayer, "Bea", clock.get()))));
    services.provide(EconomyStatsRead.class, economyStats);
    // The roster names a discovered player, and a stranger who must not be exported for it.
    services.provide(
        LegacyNameRead.class,
        () ->
            CompletableFuture.completedFuture(
                List.of(
                    new RecordedName(thirdPlayer, "Cyd", null),
                    new RecordedName(new UUID(0L, 7777L), "Stranger", null))));

    var matchId = UUID.fromString("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
    var matchSummary =
        new SndAnalyticsRead.MatchSummary(
            matchId,
            "dust",
            Instant.parse("2026-11-22T11:50:00Z"),
            Instant.parse("2026-11-22T11:55:00Z"),
            300_000L,
            "red",
            "BOMB_EXPLODED",
            1,
            3,
            List.of(
                new SndAnalyticsRead.MatchPlayerSummary(
                    firstPlayer,
                    "Alice",
                    "red",
                    "trooper",
                    "WIN",
                    4,
                    1,
                    2,
                    110,
                    40,
                    1,
                    0,
                    1,
                    1,
                    3,
                    12,
                    7,
                    1,
                    280_000L,
                    50L)));
    // Recorded before rwf V3__match_stats: no end reason, so it cannot be a completed-match event.
    var legacyMatch =
        new SndAnalyticsRead.MatchSummary(
            UUID.fromString("bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"),
            "training-yard",
            Instant.parse("2026-10-09T11:50:00Z"),
            Instant.parse("2026-10-09T11:51:00Z"),
            60_000L,
            "blue",
            null,
            1,
            7,
            List.of());
    var rwfAnalytics = mock(SndAnalyticsRead.class);
    when(rwfAnalytics.recentMatches(anyInt()))
        .thenReturn(CompletableFuture.completedFuture(List.of(matchSummary, legacyMatch)));
    when(rwfAnalytics.knownPlayers()).thenReturn(CompletableFuture.completedFuture(Set.of()));
    when(rwfAnalytics.playerExtras(any()))
        .thenReturn(
            CompletableFuture.completedFuture(
                new SndAnalyticsRead.PlayerRwfExtras(0, 0, 0, 0L, 0, 0, 0)));
    when(rwfAnalytics.kitStats(any())).thenReturn(CompletableFuture.completedFuture(List.of()));
    when(rwfAnalytics.mapSummaries())
        .thenReturn(
            CompletableFuture.completedFuture(
                List.of(
                    new SndAnalyticsRead.MapSummaryRow("dust", 5, 3, 2, 0, 240_000L, 40, 5, 3))));
    when(rwfAnalytics.recordedNames()).thenReturn(CompletableFuture.completedFuture(List.of()));
    services.provide(SndAnalyticsRead.class, rwfAnalytics);

    var creativeStats = mock(CreativeStatsRead.class);
    when(creativeStats.allPlots(anyInt()))
        .thenReturn(
            CompletableFuture.completedFuture(
                List.of(
                    new CreativeStatsRead.PlotSummary(
                        1, 2, firstPlayer, "Tower", "Tall", "PLAINS", 64, 128, 4.5, 2, 1))));
    services.provide(CreativeStatsRead.class, creativeStats);

    var unknownSeasonalPlayer = new UUID(0L, 9999L);
    var namedOfflineSeasonalPlayer = new UUID(0L, 9998L);
    var seasonalStats = mock(SeasonalStatsRead.class);
    when(seasonalStats.snapshot())
        .thenReturn(
            CompletableFuture.completedFuture(
                new SeasonalStatsRead.Snapshot(
                    "America/Los_Angeles",
                    List.of(
                        new SeasonalStatsRead.ActiveEvent(
                            new SeasonalStatsRead.EventMeta(
                                "winterfest", "Winterfest", "snowfall", "snowflakes"),
                            new SeasonalStatsRead.EventWindow("2026-12-01", "2026-12-31", true),
                            List.of(
                                new SeasonalStatsRead.ActivitySnapshot(
                                    new SeasonalStatsRead.ActivityMeta(
                                        "snowball-drive", "Snowball Drive", "goal"),
                                    new SeasonalStatsRead.ActivityMetrics(4_200L, 5_000L, 19),
                                    List.of(
                                        new SeasonalStatsRead.Standing(
                                            firstPlayer, "StaleName", 800L),
                                        new SeasonalStatsRead.Standing(
                                            namedOfflineSeasonalPlayer, "Frosty", 400L),
                                        new SeasonalStatsRead.Standing(
                                            unknownSeasonalPlayer,
                                            unknownSeasonalPlayer.toString(),
                                            250L)))))),
                    List.of(
                        new SeasonalStatsRead.UpcomingEvent(
                            "spring-bloom", "Spring Bloom", "2027-03-20", "2027-04-05")))));
    services.provide(SeasonalStatsRead.class, seasonalStats);

    try (var db = StormDatabase.open(tempDir.resolve("backfill-test.db"))) {
      db.migrate("stats", JooqStatsStore.class.getClassLoader());
      var store = new JooqStatsStore(db);
      store
          .save(
              new StatsWrite(
                  List.of(
                      new StatsWrite.PlayerDelta(
                          firstPlayer, "Alice", clock.get().toEpochMilli(), 0, 0, 1, 0, 0, 0)),
                  null,
                  null,
                  List.of()))
          .get();

      try (var service =
          new StatsService(
              new StatsService.Dependencies(
                  CONFIG, store, transport, () -> CompletableFuture.completedFuture(true)),
              new StatsService.Clocks(clock::get, UUID::randomUUID, LOG))) {
        var ports = StatsAnalyticsPorts.discover(services);
        var assembler =
            new PlayerSnapshotAssembler(
                ports, store, PlayerSnapshotAssembler.SavedPlayerSources.none(), LOG);
        var coordinator =
            new StatsBackfillCoordinator(
                new StatsBackfillCoordinator.Dependencies(
                    service,
                    ports,
                    assembler,
                    VanillaPlayerData.empty(),
                    new SkinBackfill(
                        new SkinBackfill.Dependencies(
                            store,
                            uuid ->
                                CompletableFuture.failedFuture(new AssertionError("no lookups")),
                            SkinBackfill.Limits.DEFAULT),
                        clock::get,
                        LOG),
                    Set::of),
                clock::get,
                LOG);

        // First backfill: 55 players across 3 chunks (25, 25, 5) + 1 RWF match!
        var firstRun = coordinator.runBackfill().get();
        assertThat(firstRun.chunksProcessed()).isEqualTo(3);
        assertThat(firstRun.playersEvaluated()).isEqualTo(55);
        assertThat(firstRun.playersBuffered()).isEqualTo(55);
        assertThat(firstRun.rwfMatchesQueued()).isEqualTo(1);

        // Verify deterministic RWF match eventId in outbox
        var pending = store.pendingEvents(10).get();
        assertThat(pending).hasSize(1);
        assertThat(pending.getFirst().eventId())
            .isEqualTo(SndMatchMapper.deterministicEventId(matchId));
        var eventJson = JSON.readTree(pending.getFirst().eventJson());
        assertThat(eventJson.required("type").asString()).isEqualTo("rwf_match_completed");
        assertThat(eventJson.required("mapId").asString()).isEqualTo("dust");

        // Flush clears buffered snapshots and events
        service.flush().get();
        var firstFlushedPlayers =
            exportedBatches.stream().mapToInt(b -> b.playerSnapshots().size()).sum();
        assertThat(firstFlushedPlayers).isEqualTo(55);
        // Players the backfill cannot name read as "Unknown player", never a piece of their id.
        var exportedNames =
            exportedBatches.stream()
                .flatMap(batch -> batch.playerSnapshots().stream())
                .map(StatsWire.PlayerGameplaySnapshot::playerName)
                .toList();
        assertThat(exportedNames).containsOnly("Alice", "Bea", "Cyd", "Unknown player");
        assertThat(exportedNames).filteredOn("Unknown player"::equals).hasSize(52);

        // Second backfill with unchanged data -> 0 players buffered, 0 RWF matches re-queued!
        clock.set(clock.get().plusSeconds(3600));
        var secondRun = coordinator.runBackfill().get();
        assertThat(secondRun.chunksProcessed()).isEqualTo(3);
        assertThat(secondRun.playersEvaluated()).isEqualTo(55);
        assertThat(secondRun.playersBuffered()).isZero();
        assertThat(secondRun.rwfMatchesQueued()).isZero();

        // Third backfill after Alice's crystals change -> ONLY 1 player buffered!
        firstPlayerCrystals.set(999L);
        clock.set(clock.get().plusSeconds(3600));
        var thirdRun = coordinator.runBackfill().get();
        assertThat(thirdRun.playersBuffered()).isEqualTo(1);

        // Domain snapshots: first sample buffers, second identical sample skips!
        assertThat(coordinator.sampleDomainSnapshots().get()).isTrue();
        assertThat(coordinator.sampleDomainSnapshots().get()).isFalse();

        exportedBatches.clear();
        service.flush().get();
        assertThat(exportedBatches).hasSize(1);
        var domain = Objects.requireNonNull(exportedBatches.getFirst().domainSnapshots());
        assertThat(domain.creativePlots()).hasSize(1);
        assertThat(domain.creativePlots().getFirst().ownerName()).isEqualTo("Alice");
        assertThat(domain.rwfMaps()).hasSize(1);
        var seasonal = Objects.requireNonNull(domain.seasonal());
        assertThat(seasonal.timeZone()).isEqualTo("America/Los_Angeles");
        assertThat(seasonal.activeEvents()).hasSize(1);
        assertThat(seasonal.activeEvents().getFirst().inGracePeriod()).isTrue();
        var leaders = seasonal.activeEvents().getFirst().activities().getFirst().leaders();
        assertThat(leaders)
            .extracting(SeasonalWire.Standing::name)
            .containsExactly("Alice", "Frosty", "Unknown player");
        assertThat(seasonal.upcomingEvents()).hasSize(1);
      }
    }
  }
}
