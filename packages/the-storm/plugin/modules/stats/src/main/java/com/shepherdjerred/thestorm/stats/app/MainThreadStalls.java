package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import java.time.Duration;
import java.util.List;
import java.util.OptionalLong;
import java.util.function.LongSupplier;

/**
 * Counts main-thread freezes. A task meant to run every {@link #PERIOD} notices, once the server
 * thaws, that it was held up; the count survives a freeze too short for any scrape to see.
 */
public final class MainThreadStalls {

  private static final Duration PERIOD = Duration.ofSeconds(1);
  static final String STALLS = "thestorm_main_thread_stalls_total";

  /** Longer than ordinary lag, and short of the 10 s at which Paper's watchdog speaks up. */
  static final Duration THRESHOLD = Duration.ofSeconds(5);

  private final GameMetrics.Counter stalls;
  private final LongSupplier nanoTime;
  private OptionalLong lastBeat = OptionalLong.empty();

  MainThreadStalls(GameMetrics metrics, LongSupplier nanoTime) {
    this.stalls =
        metrics.counter(
            STALLS, "Times the main thread stopped for more than five seconds.", List.of());
    this.nanoTime = nanoTime;
    // Prometheus cannot see an increase from a series that did not exist yet.
    stalls.add(0L);
  }

  /** Counts freezes until the returned task is cancelled. */
  public static Cancellable watch(Scheduler scheduler, GameMetrics metrics) {
    var stalls = new MainThreadStalls(metrics, System::nanoTime);
    return scheduler.repeatOnMainThread(PERIOD, PERIOD, stalls::beat);
  }

  /** Runs on the main thread every {@link #PERIOD}. The first beat only starts the clock. */
  void beat() {
    var now = nanoTime.getAsLong();
    if (lastBeat.isPresent() && now - lastBeat.getAsLong() > THRESHOLD.toNanos()) {
      stalls.increment();
    }
    lastBeat = OptionalLong.of(now);
  }
}
