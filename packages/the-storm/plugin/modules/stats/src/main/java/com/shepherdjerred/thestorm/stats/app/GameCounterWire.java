package com.shepherdjerred.thestorm.stats.app;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.util.List;

/** Wire records for anonymous gameplay totals. */
public final class GameCounterWire {
  public static final String TYPE = "game_counters";
  public static final int MAX_ROWS = 256;

  private GameCounterWire() {}

  /** How often {@code subkey} happened in {@code world} (a world bucket) during the hour. */
  public record Row(String key, String subkey, String world, long count) {}

  public record Tracked(String key, String since) {}

  /**
   * New counts for the UTC hour starting at {@code bucketStart}. They add to any sent earlier for
   * the same hour. {@code tracked} is filled only when every count up to the event's time has been
   * sent.
   */
  public record Counts(String bucketStart, List<Row> counts, List<Tracked> tracked) {
    public Counts {
      counts = List.copyOf(counts);
      tracked = List.copyOf(tracked);
    }
  }

  public record Event(String type, String eventId, String occurredAt, @JsonUnwrapped Counts totals)
      implements StatsWire.ExtensionEvent {}
}
