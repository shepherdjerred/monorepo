package com.shepherdjerred.thestorm.mobs.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.essentials.app.ActivityFeed;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiConsumer;
import org.junit.jupiter.api.Test;

final class MobProgressionTimeTest {
  private static final UUID PLAYER = UUID.fromString("00000000-0000-0000-0000-000000000001");
  private Instant now = Instant.parse("2026-12-11T00:00:00Z");
  private final MemoryStore store = new MemoryStore();
  private final Feed feed = new Feed();

  @Test
  void accountsForActiveTimeDuringStartupButKeepsSpawnCeilingSafeUntilLoaded() {
    var progression = clock();
    feed.activity(true);
    advance(Duration.ofSeconds(12));

    assertThat(progression.millis(PLAYER)).isZero();
    store.load.complete(Map.of(PLAYER, 60_000L));

    assertThat(progression.millis(PLAYER)).isEqualTo(72_000);
    progression.stop();
    assertThat(store.saved).containsEntry(PLAYER, 72_000L);
  }

  @Test
  void checkpointsActiveTimeAndPausesThroughAfkDisconnectAndRestart() {
    var progression = clock();
    store.load.complete(Map.of());
    feed.activity(true);
    advance(Duration.ofSeconds(30));
    feed.activity(true);
    assertThat(store.saved).isEmpty();

    advance(Duration.ofSeconds(30));
    feed.activity(true);
    assertThat(store.saved).containsEntry(PLAYER, 60_000L);

    advance(Duration.ofSeconds(15));
    feed.activity(false);
    advance(Duration.ofHours(15));
    assertThat(progression.millis(PLAYER)).isEqualTo(75_000);
    assertThat(store.saved).containsEntry(PLAYER, 75_000L);

    feed.activity(true);
    advance(Duration.ofSeconds(25));
    feed.activity(false);
    advance(Duration.ofHours(2));
    feed.activity(true);
    advance(Duration.ofSeconds(5));
    progression.stop();
    assertThat(store.saved).containsEntry(PLAYER, 105_000L);

    store.load = CompletableFuture.completedFuture(Map.copyOf(store.saved));
    var restarted = clock();
    advance(Duration.ofHours(10));
    assertThat(restarted.millis(PLAYER)).isEqualTo(105_000);
    restarted.stop();
  }

  @Test
  void resetWinsOverHistoryLoadedAsynchronously() {
    var progression = clock();
    progression.reset(PLAYER).join();
    feed.activity(true);
    advance(Duration.ofSeconds(3));
    store.load.complete(Map.of(PLAYER, 360_000_000L));

    assertThat(progression.millis(PLAYER)).isEqualTo(3_000);
    progression.stop();
    assertThat(store.saved).containsEntry(PLAYER, 3_000L);
  }

  @Test
  void loadingFlushesTimePausedBeforeTheInitialReadFinished() {
    var progression = clock();
    feed.activity(true);
    advance(Duration.ofSeconds(20));
    feed.activity(false);
    store.load.complete(Map.of(PLAYER, 90_000L));
    advance(Duration.ofHours(1));

    assertThat(store.saved).containsEntry(PLAYER, 110_000L);
    progression.stop();
  }

  private MobProgressionTime clock() {
    return new MobProgressionTime(
        () -> now,
        store,
        feed,
        error -> {
          throw new AssertionError(error);
        });
  }

  private void advance(Duration duration) {
    now = now.plus(duration);
  }

  private static final class MemoryStore implements MobProgressionTimeStore {
    CompletableFuture<Map<UUID, Long>> load = new CompletableFuture<>();
    final Map<UUID, Long> saved = new HashMap<>();

    @Override
    public CompletableFuture<Map<UUID, Long>> load() {
      return load;
    }

    @Override
    public CompletableFuture<Void> save(UUID player, long activeMillis) {
      saved.put(player, activeMillis);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Void> reset(UUID player) {
      saved.remove(player);
      return CompletableFuture.completedFuture(null);
    }
  }

  private static final class Feed implements ActivityFeed {
    private BiConsumer<UUID, Boolean> listener = Feed::ignore;

    private static void ignore(UUID player, Boolean active) {}

    @Override
    public Runnable observe(BiConsumer<UUID, Boolean> observer) {
      listener = observer;
      return () -> listener = Feed::ignore;
    }

    void activity(boolean active) {
      listener.accept(PLAYER, active);
    }
  }
}
