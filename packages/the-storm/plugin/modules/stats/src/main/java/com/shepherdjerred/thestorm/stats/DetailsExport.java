package com.shepherdjerred.thestorm.stats;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.stats.adapter.db.DetailsStore;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.app.StatsTransport;
import com.shepherdjerred.thestorm.stats.app.details.DetailStream;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Reads each detail stream when it is due and queues what changed. Nothing is read or queued until
 * storm-stats says it accepts details, so either side can deploy first.
 */
final class DetailsExport implements AutoCloseable {
  static final Duration PERIOD = Duration.ofMinutes(5);
  private static final Duration FIRST_EXPORT = Duration.ofMinutes(2);

  private final ModuleContext context;
  private final StatsService service;
  private final List<DetailStream<?>> streams;
  private final DetailsStore store;
  private final Map<String, Instant> lastRead = new ConcurrentHashMap<>();
  private final AtomicBoolean running = new AtomicBoolean();
  private final Cancellable task;

  DetailsExport(ModuleContext context, StatsService service, List<DetailStream<?>> streams) {
    this.context = context;
    this.service = service;
    this.streams = List.copyOf(streams);
    store = new DetailsStore(context.database());
    task =
        context
            .scheduler()
            .repeatOnMainThread(
                FIRST_EXPORT,
                PERIOD,
                () -> {
                  var _ = export();
                });
  }

  /** Completes with the number of events queued. */
  CompletableFuture<Integer> export() {
    if (!running.compareAndSet(false, true)) {
      return CompletableFuture.completedFuture(0);
    }
    return service
        .supports(StatsTransport::supportsDetails)
        .thenCompose(supported ->
            supported
                ? store.enqueueResets().thenCompose(this::exportDue)
                : CompletableFuture.completedFuture(0))
        .exceptionally(failure -> {
          context.logger().error("Could not export player resets to storm-stats", failure);
          return 0;
        })
        .whenComplete((queued, failure) -> running.set(false));
  }

  private CompletableFuture<Integer> exportDue(int resets) {
    var total = CompletableFuture.completedFuture(resets);
    for (var stream : streams) {
      total = total.thenCompose(before -> exportOne(stream).thenApply(queued -> before + queued));
    }
    return total;
  }

  /** One stream's failure doesn't hold back the others. It is read again on the next run. */
  private <R> CompletableFuture<Integer> exportOne(DetailStream<R> stream) {
    var at = context.time().instant();
    var last = lastRead.get(stream.type());
    if (last != null && at.isBefore(last.plus(stream.period()))) {
      return CompletableFuture.completedFuture(0);
    }
    return CompletableFuture.completedFuture(stream)
        .thenCompose(due -> due.read().get())
        .thenCompose(rows -> store.enqueue(stream, rows, at))
        .thenApply(queued -> {
          lastRead.put(stream.type(), at);
          return queued;
        })
        .exceptionally(failure -> {
          context.logger().error("Could not export {} to storm-stats", stream.type(), failure);
          return 0;
        });
  }

  @Override
  public void close() {
    task.cancel();
  }
}
