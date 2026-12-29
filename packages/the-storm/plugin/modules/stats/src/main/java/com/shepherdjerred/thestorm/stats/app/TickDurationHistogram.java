package com.shepherdjerred.thestorm.stats.app;

import java.util.ArrayList;
import java.util.List;

/** Counts each completed tick once. Observation and snapshot run on the main thread. */
public final class TickDurationHistogram {

  /** Finite bucket ceilings in milliseconds. The count is the implicit +Inf bucket. */
  public static final List<Integer> BOUNDS_MS = List.of(25, 40, 50, 75, 100, 250, 500, 1_000);

  private final long[] buckets = new long[BOUNDS_MS.size()];
  private long count;
  private double sumMs;

  public void observe(double durationMs) {
    for (int i = 0; i < buckets.length; i++) {
      if (durationMs <= BOUNDS_MS.get(i)) {
        buckets[i]++;
        break;
      }
    }
    count++;
    sumMs += durationMs;
  }

  /** Freezes the complete histogram for an off-thread scrape. */
  public Snapshot snapshot() {
    var cumulative = new ArrayList<Long>(buckets.length);
    long running = 0;
    for (long bucket : buckets) {
      running += bucket;
      cumulative.add(running);
    }
    return new Snapshot(List.copyOf(cumulative), count, sumMs / 1_000.0);
  }

  public record Snapshot(List<Long> cumulative, long count, double sumSeconds) {}
}
