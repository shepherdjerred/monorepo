package com.shepherdjerred.thestorm.stats;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.stats.adapter.db.GameCounterStore;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsTransport;
import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import java.util.stream.Stream;

/**
 * Saves gameplay totals every {@link #SAVE_PERIOD} and queues them for storm-stats every {@link
 * #EXPORT_PERIOD}. The main thread only copies the counts; SQLite and HTTP run elsewhere.
 */
final class GameCounterExport implements AutoCloseable {
  static final String FOLDED_METRIC = "thestorm_game_counters_folded_total";
  static final Duration SAVE_PERIOD = Duration.ofSeconds(10);
  static final Duration EXPORT_PERIOD = Duration.ofMinutes(5);
  private static final Duration FIRST_EXPORT = Duration.ofMinutes(1);
  private static final int MAX_EVENTS = 20;

  private final ModuleContext context;
  private final StatsService service;
  private final Supplier<UUID> ids;
  private final GameCounters counters;
  private final GameCounterStore store;
  private final GameMetrics.Counter folded;
  private final Set<GameCounter> warned = ConcurrentHashMap.newKeySet();
  private final Cancellable saveTask;
  private final Cancellable exportTask;

  GameCounterExport(ModuleContext context, StatsService service, Supplier<UUID> ids) {
    this.context = context;
    this.service = service;
    this.ids = ids;
    counters = context.services().require(GameCounters.class);
    store = new GameCounterStore(context.database());
    folded =
        context
            .services()
            .require(GameMetrics.class)
            .counter(
                FOLDED_METRIC,
                "Gameplay counts kept as other: subkey undeclared or past the limit.",
                List.of("counter"));
    var scheduler = context.scheduler();
    saveTask =
        scheduler.repeatOnMainThread(
            SAVE_PERIOD,
            SAVE_PERIOD,
            () -> {
              var _ = save();
            });
    exportTask =
        scheduler.repeatOnMainThread(
            FIRST_EXPORT,
            EXPORT_PERIOD,
            () -> {
              var _ = export();
            });
  }

  /** Completes with whether everything counted so far is now in SQLite. */
  CompletableFuture<Boolean> save() {
    var batch = counters.drain();
    if (batch.isEmpty()) {
      return CompletableFuture.completedFuture(true);
    }
    return store
        .save(batch, context.time().instant())
        .handle((other, failure) -> {
          if (failure != null) {
            counters.restore(batch);
            context.logger().error("Could not save gameplay counts; they will retry", failure);
            return false;
          }
          other.forEach(this::reportFolded);
          return true;
        });
  }

  private void reportFolded(GameCounter counter, long count) {
    folded.add(count, counter.key());
    if (warned.add(counter)) {
      context
          .logger()
          .warn(
              "Gameplay counter {} got subkeys that are undeclared or past its limit of {}; "
                  + "counting them as {}",
              counter.key(),
              counter.maxSubkeys(),
              GameCounters.OTHER);
    }
  }

  /** Support is asked for every time, so counts stay here if storm-stats is rolled back. */
  CompletableFuture<Integer> export() {
    var at = context.time().instant();
    var eventIds = Stream.generate(ids).limit(MAX_EVENTS).toList();
    return save()
        .thenCompose(saved ->
            saved
                ? service.supports(StatsTransport::supportsGameCounters)
                : CompletableFuture.completedFuture(false))
        .thenCompose(
            ready -> ready ? store.enqueue(eventIds, at) : CompletableFuture.completedFuture(0))
        .exceptionally(failure -> {
          context.logger().error("Could not export gameplay counts", failure);
          return 0;
        });
  }

  @Override
  public void close() {
    saveTask.cancel();
    exportTask.cancel();
    var _ = save();
  }
}
