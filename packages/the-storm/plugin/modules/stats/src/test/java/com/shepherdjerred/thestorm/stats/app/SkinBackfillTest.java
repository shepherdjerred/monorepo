package com.shepherdjerred.thestorm.stats.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import com.shepherdjerred.thestorm.stats.app.SkinProfileResolver.Lookup;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

final class SkinBackfillTest {

  private static final Logger LOG = LoggerFactory.getLogger(SkinBackfillTest.class);
  private static final StatsConfig CONFIG =
      new StatsConfig(
          "The Storm",
          "https://ts-mc.net",
          "STORM_STATS_INGEST_URL",
          "STORM_STATS_INGEST_TOKEN",
          15,
          60);
  private static final String HASH_A = "a".repeat(64);
  private static final String HASH_B = "b".repeat(64);
  private static final Instant NOW = Instant.parse("2026-12-09T12:00:00Z");
  private static final SkinBackfill.Limits TEST_LIMITS =
      new SkinBackfill.Limits(Duration.ZERO, Duration.ofDays(7), 100);

  @TempDir Path tempDir;

  private final AtomicReference<Instant> clock = new AtomicReference<>(NOW);
  private final FakeResolver resolver = new FakeResolver();
  private StormDatabase database;
  private JooqStatsStore store;

  @BeforeEach
  void openDatabase() {
    database = StormDatabase.open(tempDir.resolve("skin-test.db"));
    database.migrate("stats", JooqStatsStore.class.getClassLoader());
    store = new JooqStatsStore(database);
  }

  @AfterEach
  void closeDatabase() {
    database.close();
  }

  @Test
  void looksUpOnlyOfflineJavaPlayersWithNoStoredHashAndNoRecentAttempt() throws Exception {
    var fresh = uuid(1);
    var alreadyKnown = uuid(2);
    var online = uuid(3);
    var bedrock = new UUID(0L, 4L);
    var attemptedYesterday = uuid(5);
    var attemptedLastWeek = uuid(6);
    store.recordSkinTextureHash(alreadyKnown, HASH_B).get();
    store.recordSkinLookup(attemptedYesterday, null, NOW.minus(Duration.ofDays(1))).get();
    store.recordSkinLookup(attemptedLastWeek, null, NOW.minus(Duration.ofDays(7))).get();
    resolver.answers.put(fresh, new Lookup.Found(HASH_A));
    resolver.answers.put(attemptedLastWeek, new Lookup.Found(null));

    var outcome =
        backfill(TEST_LIMITS)
            .run(
                List.of(
                    fresh, alreadyKnown, online, bedrock, attemptedYesterday, attemptedLastWeek),
                Set.of(online))
            .get();

    assertThat(resolver.lookups).containsExactly(fresh, attemptedLastWeek);
    assertThat(outcome.candidates()).isEqualTo(2);
    assertThat(outcome.lookedUp()).isEqualTo(2);
    assertThat(outcome.learned()).containsExactly(fresh);
    assertThat(outcome.stoppedBy()).isNull();
    assertThat(store.readSkin(fresh).get()).isEqualTo(new StatsStore.Skin(HASH_A, NOW));
    assertThat(store.readSkin(attemptedLastWeek).get()).isEqualTo(new StatsStore.Skin(null, NOW));
    assertThat(store.readSkin(alreadyKnown).get().textureHash()).isEqualTo(HASH_B);
  }

  @Test
  void aPlayerThatCannotResolveIsRetriedOnlyAfterTheRetryWindow() throws Exception {
    var ghost = uuid(7);
    resolver.answers.put(ghost, new Lookup.Unresolvable(404));

    var first = backfill(TEST_LIMITS).run(List.of(ghost), Set.of()).get();
    assertThat(first.unresolved()).isEqualTo(1);
    assertThat(first.learned()).isEmpty();

    clock.set(NOW.plus(Duration.ofDays(6)));
    assertThat(backfill(TEST_LIMITS).run(List.of(ghost), Set.of()).get().candidates()).isZero();
    assertThat(resolver.lookups).hasSize(1);

    clock.set(NOW.plus(Duration.ofDays(7)));
    assertThat(backfill(TEST_LIMITS).run(List.of(ghost), Set.of()).get().candidates()).isEqualTo(1);
    assertThat(resolver.lookups).hasSize(2);
  }

  @Test
  void spacesLookupsApart() throws Exception {
    var players = List.of(uuid(10), uuid(11), uuid(12));
    var spacing = Duration.ofMillis(80);

    backfill(new SkinBackfill.Limits(spacing, Duration.ofDays(7), 100))
        .run(players, Set.of())
        .get();

    assertThat(resolver.startedAtNanos).hasSize(3);
    for (int i = 1; i < 3; i++) {
      var gap =
          Duration.ofNanos(resolver.startedAtNanos.get(i) - resolver.startedAtNanos.get(i - 1));
      assertThat(gap).isGreaterThanOrEqualTo(spacing);
    }
  }

  @Test
  void stopsTheCycleOnRateLimitingAndRemembersThePlayerThatHitIt() throws Exception {
    var first = uuid(20);
    var limited = uuid(21);
    var never = uuid(22);
    resolver.answers.put(first, new Lookup.Found(HASH_A));
    resolver.answers.put(limited, new Lookup.RateLimited());

    var outcome = backfill(TEST_LIMITS).run(List.of(first, limited, never), Set.of()).get();

    assertThat(resolver.lookups).containsExactly(first, limited);
    assertThat(outcome.stoppedBy()).isEqualTo("HTTP 429");
    assertThat(outcome.lookedUp()).isEqualTo(2);
    assertThat(store.readSkin(limited).get()).isEqualTo(new StatsStore.Skin(null, NOW));
    assertThat(store.readSkin(never).get()).isEqualTo(StatsStore.Skin.UNKNOWN);
  }

  @Test
  void stopsTheCycleOnAServerErrorWithoutRememberingTheAttempt() throws Exception {
    var down = uuid(30);
    var never = uuid(31);
    resolver.answers.put(down, new Lookup.ServerError(503));

    var outcome = backfill(TEST_LIMITS).run(List.of(down, never), Set.of()).get();

    assertThat(resolver.lookups).containsExactly(down);
    assertThat(outcome.stoppedBy()).isEqualTo("HTTP 503");
    assertThat(store.readSkin(down).get()).isEqualTo(StatsStore.Skin.UNKNOWN);
  }

  @Test
  void stopsTheCycleOnAnUnexpectedFailureWithoutRememberingTheAttempt() throws Exception {
    var broken = uuid(40);
    var never = uuid(41);
    resolver.failures.put(broken, new IllegalStateException("boom"));

    var outcome = backfill(TEST_LIMITS).run(List.of(broken, never), Set.of()).get();

    assertThat(resolver.lookups).containsExactly(broken);
    assertThat(outcome.stoppedBy()).isEqualTo("unexpected failure");
    assertThat(store.readSkin(broken).get()).isEqualTo(StatsStore.Skin.UNKNOWN);
  }

  @Test
  void capsTheLookupsOfOneCycle() throws Exception {
    var players = new ArrayList<UUID>();
    for (int i = 0; i < 5; i++) {
      players.add(uuid(50 + i));
    }

    var outcome =
        backfill(new SkinBackfill.Limits(Duration.ZERO, Duration.ofDays(7), 2))
            .run(players, Set.of())
            .get();

    assertThat(outcome.candidates()).isEqualTo(2);
    assertThat(resolver.lookups).containsExactly(players.get(0), players.get(1));
  }

  @Test
  void coordinatorSnapshotsALearnedSkinAndDeduplicatesItNextCycle() throws Exception {
    var learned = uuid(60);
    var onlinePlayer = uuid(61);
    var exported = new ArrayList<StatsWire.IngestBatch>();
    StatsTransport transport =
        new StatsTransport() {
          @Override
          public CompletableFuture<Void> send(StatsWire.IngestBatch batch) {
            exported.add(batch);
            return CompletableFuture.completedFuture(null);
          }

          @Override
          public void close() {}
        };
    store
        .save(
            new StatsWrite(
                List.of(
                    new StatsWrite.PlayerDelta(
                        learned, "Learned", NOW.toEpochMilli(), 0, 0, 1, 0, 0, 0),
                    new StatsWrite.PlayerDelta(
                        onlinePlayer, "Online", NOW.toEpochMilli(), 0, 0, 1, 0, 0, 0)),
                null,
                null,
                List.of()))
        .get();
    resolver.answers.put(learned, new Lookup.Found(HASH_A));

    try (var service =
        new StatsService(
            new StatsService.Dependencies(
                CONFIG, store, transport, () -> CompletableFuture.completedFuture(true)),
            new StatsService.Clocks(clock::get, UUID::randomUUID, LOG))) {
      var ports = StatsAnalyticsPorts.discover(new Services());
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
                  backfill(TEST_LIMITS),
                  () -> Set.of(onlinePlayer)),
              clock::get,
              LOG);

      var first = coordinator.runBackfill().get();
      assertThat(first.playersEvaluated()).isEqualTo(2);
      assertThat(first.skins().learned()).containsExactly(learned);
      // Both players buffered by the chunk, then the learned player again with its hash.
      assertThat(first.playersBuffered()).isEqualTo(3);
      assertThat(resolver.lookups).containsExactly(learned);

      service.flush().get();
      var skins = new HashMap<String, String>();
      for (var snapshot : exported.stream().flatMap(b -> b.playerSnapshots().stream()).toList()) {
        skins.put(snapshot.playerUuid(), snapshot.skinTextureHash());
      }
      assertThat(skins).containsEntry(learned.toString(), HASH_A);
      assertThat(skins).containsEntry(onlinePlayer.toString(), null);

      // Nothing changed: no lookups, nothing buffered.
      var second = coordinator.runBackfill().get();
      assertThat(second.playersBuffered()).isZero();
      assertThat(second.skins().candidates()).isZero();

      // The stored hash is part of the dedup hash.
      store.recordSkinTextureHash(learned, HASH_B).get();
      var third = coordinator.runBackfill().get();
      assertThat(third.playersBuffered()).isEqualTo(1);
    }
  }

  private SkinBackfill backfill(SkinBackfill.Limits limits) {
    return new SkinBackfill(
        new SkinBackfill.Dependencies(store, resolver, limits), clock::get, LOG);
  }

  private static UUID uuid(int n) {
    return new UUID(0x1111_2222_3333_4444L, 0x8000_0000_0000_0000L + n);
  }

  private static final class FakeResolver implements SkinProfileResolver {
    private final Map<UUID, Lookup> answers = new HashMap<>();
    private final Map<UUID, RuntimeException> failures = new HashMap<>();
    private final List<UUID> lookups = new CopyOnWriteArrayList<>();
    private final List<Long> startedAtNanos = new CopyOnWriteArrayList<>();

    @Override
    public CompletableFuture<Lookup> lookup(UUID player) {
      lookups.add(player);
      startedAtNanos.add(System.nanoTime());
      var failure = failures.get(player);
      if (failure != null) {
        return CompletableFuture.failedFuture(failure);
      }
      return CompletableFuture.completedFuture(
          answers.getOrDefault(player, new Lookup.Found(null)));
    }
  }
}
