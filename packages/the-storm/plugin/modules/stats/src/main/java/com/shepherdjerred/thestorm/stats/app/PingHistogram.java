package com.shepherdjerred.thestorm.stats.app;

import java.util.List;
import java.util.concurrent.atomic.LongAdder;

/**
 * A cumulative Prometheus histogram of player pings in milliseconds. Observed on the main thread,
 * read by the metrics endpoint's thread.
 */
public final class PingHistogram {

  /** Upper bucket bounds in milliseconds; {@code +Inf} is implied. */
  public static final List<Long> BOUNDS =
      List.of(50L, 100L, 200L, 500L, 1_000L, 2_500L, 5_000L, 10_000L, 30_000L);

  private final LongAdder[] buckets = new LongAdder[BOUNDS.size()];
  private final LongAdder count = new LongAdder();
  private final LongAdder sum = new LongAdder();

  public PingHistogram() {
    for (var i = 0; i < buckets.length; i++) {
      buckets[i] = new LongAdder();
    }
  }

  /** Records one ping; negative pings (not yet measured) are ignored. */
  public void observe(long pingMs) {
    if (pingMs < 0L) {
      return;
    }
    for (var i = 0; i < buckets.length; i++) {
      if (pingMs <= BOUNDS.get(i)) {
        buckets[i].increment();
      }
    }
    count.increment();
    sum.add(pingMs);
  }

  /** A consistent-enough copy: cumulative bucket counts, then the count and the sum. */
  public Snapshot snapshot() {
    var cumulative = new long[buckets.length];
    for (var i = 0; i < buckets.length; i++) {
      cumulative[i] = buckets[i].sum();
    }
    var total = count.sum();
    return new Snapshot(java.util.Arrays.stream(cumulative).boxed().toList(), total, sum.sum());
  }

  /** Cumulative counts per {@link #BOUNDS} entry, the total count and the sum of pings. */
  public record Snapshot(List<Long> cumulative, long count, long sum) {}
}
