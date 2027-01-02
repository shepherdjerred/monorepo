package com.shepherdjerred.thestorm.stats.app;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import tools.jackson.databind.json.JsonMapper;

/** Chooses how many queued events fit in one request. */
final class OutboxBatch {
  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final int MAX_EVENT_BYTES = 1_000_000;

  private static final int MAX_BATCH_BYTES = 1_800_000;

  private OutboxBatch() {}

  /** Hold new event formats until supported, without blocking unrelated queued events. */
  static CompletableFuture<List<StatsStore.PendingEvent>> pending(
      StatsStore store, StatsTransport transport) {
    return store
        .pendingEvents(StatsWire.MAX_EVENTS_PER_BATCH)
        .thenCompose(events -> {
          boolean hasDuels =
              events.stream()
                  .anyMatch(event -> event.eventJson().contains("\"duel_match_completed\""));
          boolean survival = events.stream().anyMatch(OutboxBatch::hasSurvivalDetails);
          if (!hasDuels && !survival) return CompletableFuture.completedFuture(events);
          var arenas =
              survival
                  ? transport.supportsArenaRunDetails()
                  : CompletableFuture.completedFuture(false);
          var duels =
              hasDuels ? transport.supportsDuelMatches() : CompletableFuture.completedFuture(false);
          return arenas.thenCompose(a ->
              duels.thenCompose(d ->
                  (!hasDuels || d) && (!survival || a)
                      ? CompletableFuture.completedFuture(events)
                      : store.pendingEvents(
                          StatsWire.MAX_EVENTS_PER_BATCH, new StatsStore.Formats(a, d))));
        });
  }

  /** Only a survival run has the key at its top level; reading each event settles it. */
  private static boolean hasSurvivalDetails(StatsStore.PendingEvent event) {
    return event.eventJson().contains("\"survival\"")
        && JSON.readTree(event.eventJson()).has("survival");
  }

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
