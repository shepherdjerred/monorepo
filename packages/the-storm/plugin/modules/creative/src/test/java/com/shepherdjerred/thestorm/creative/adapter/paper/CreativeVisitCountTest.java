package com.shepherdjerred.thestorm.creative.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.creative.app.BodyStore;
import com.shepherdjerred.thestorm.creative.app.VisitBody;
import com.shepherdjerred.thestorm.creative.domain.BodyRole;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class CreativeVisitCountTest {

  /** Stored bodies held in memory, saved and read at once. */
  private static final class Bodies implements BodyStore {
    private final List<VisitBody> stored = new ArrayList<>();

    @Override
    public CompletableFuture<Void> save(VisitBody body) {
      stored.add(body);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<List<VisitBody>> load(UUID player) {
      return CompletableFuture.completedFuture(List.copyOf(stored));
    }

    @Override
    public CompletableFuture<Void> delete(UUID player) {
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Void> delete(UUID player, BodyRole role) {
      return CompletableFuture.completedFuture(null);
    }
  }

  /** Runs main-thread work at once; a visit schedules nothing else. */
  private static final class InlineScheduler implements Scheduler {
    @Override
    public void runOnMainThread(Runnable task) {
      task.run();
    }

    @Override
    public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
      throw new UnsupportedOperationException("tests run nothing later");
    }

    @Override
    public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
      throw new UnsupportedOperationException("tests repeat nothing");
    }

    @Override
    public Executor mainThread() {
      return Runnable::run;
    }
  }

  @TempDir Path directory;

  private StormDatabase database;
  private final GameCounters counters = new GameCounters(() -> Instant.EPOCH);
  private final Bodies bodies = new Bodies();
  private WorldMock studio;
  private PlayerMock player;
  private CreativeSessions sessions;

  @BeforeEach
  void start() {
    var server = MockBukkit.mock();
    server.addSimpleWorld("world");
    studio = server.addSimpleWorld("creative");
    player = server.addPlayer("alice");
    var services = new Services();
    services.provide(GameCounters.class, counters);
    services.provide(SealedWorlds.class, new SealedWorlds());
    var plugin = MockBukkit.createMockPlugin("TheStorm");
    database = StormDatabase.open(directory.resolve("t.db"));
    var context =
        new ModuleContext(
            plugin,
            plugin.getLifecycleManager(),
            new InlineScheduler(),
            new DirectComputePool(),
            database,
            services,
            directory,
            InstantSource.fixed(Instant.EPOCH),
            RandomGenerator.getDefault(),
            plugin.getComponentLogger(),
            ProductAnalytics.disabled());
    sessions =
        new CreativeSessions(
            new CreativeSessions.Parts(context, bodies, studio, SavedPlayerData.UNAVAILABLE));
    counters.drain();
  }

  @AfterEach
  void stop() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void aVisitThatOpensIsCounted() {
    sessions.enter(player);

    assertThat(counters.drain().counts())
        .containsExactly(
            Map.entry(
                new GameCounters.Cell(
                    GameCounter.CREATIVE_VISITS, "entered", "creative", Instant.EPOCH),
                1L));
  }

  @Test
  void aVisitResumedAfterAReconnectIsNotCounted() {
    sessions.enter(player);
    sessions.quit(player);
    counters.drain();

    sessions.joined(player);

    assertThat(counters.drain().counts()).isEmpty();
  }
}
