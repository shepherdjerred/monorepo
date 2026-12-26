package com.shepherdjerred.thestorm.stats.app;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** Chooses how many queued events fit in one request. */
final class OutboxBatch {
  private static final int MAX_EVENT_BYTES = 1_000_000;

  private static final int MAX_BATCH_BYTES = 1_800_000;

  private OutboxBatch() {}

  /** Whether {@code selected} leaves no room for the snapshots in the same request. */
  static boolean crowdsOut(List<StatsStore.PendingEvent> selected, String snapshotsJson) {
    int events = selected.stream().mapToInt(event -> size(event.eventJson())).sum();
    return !selected.isEmpty() && events + size(snapshotsJson) > MAX_BATCH_BYTES;
  }

  private static int size(String json) {
    return json.getBytes(StandardCharsets.UTF_8).length;
  }

  /** The oldest events that fit, and always at least one. */
  static List<StatsStore.PendingEvent> select(List<StatsStore.PendingEvent> pending) {
    var selected = new ArrayList<StatsStore.PendingEvent>();
    int bytes = 0;
    for (var event : pending) {
      int size = size(event.eventJson());
      if (!selected.isEmpty() && bytes + size > MAX_EVENT_BYTES) {
        break;
      }
      selected.add(event);
      bytes += size;
    }
    return List.copyOf(selected);
  }
}
