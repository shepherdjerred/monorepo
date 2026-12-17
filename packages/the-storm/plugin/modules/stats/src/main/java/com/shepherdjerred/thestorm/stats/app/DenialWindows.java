package com.shepherdjerred.thestorm.stats.app;

import com.shepherdjerred.thestorm.core.protection.ProtectionDenials;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Turns core's running protection-refusal totals into one storm-stats event per window: the count
 * each key gained since the previous window. A window without refusals sends nothing. When more
 * keys changed than one event holds, the largest counts are sent and the rest roll into the next
 * window. Main thread only.
 */
public final class DenialWindows {

  private final Map<ProtectionDenials.Key, Long> sent = new HashMap<>();
  private Instant windowStart;

  public DenialWindows(Instant start) {
    this.windowStart = start;
  }

  /** Closes the window at {@code now} against the current {@code totals}. */
  public Optional<StatsWire.ProtectionDenialsEvent> close(
      Instant now, Map<ProtectionDenials.Key, Long> totals, UUID eventId) {
    var rows = new ArrayList<Map.Entry<ProtectionDenials.Key, Long>>();
    totals.forEach((key, total) -> {
      var delta = total - sent.getOrDefault(key, 0L);
      if (delta > 0L) {
        rows.add(Map.entry(key, delta));
      }
    });
    if (rows.isEmpty()) {
      windowStart = now;
      return Optional.empty();
    }
    rows.sort(
        Map.Entry.<ProtectionDenials.Key, Long>comparingByValue(Comparator.reverseOrder())
            .thenComparing(entry -> entry.getKey().toString()));
    var kept = rows.subList(0, Math.min(rows.size(), StatsWire.MAX_PROTECTION_DENIAL_ROWS));
    var wire = new ArrayList<StatsWire.ProtectionDenialRow>();
    for (var row : kept) {
      var key = row.getKey();
      sent.merge(key, row.getValue(), Long::sum);
      wire.add(
          new StatsWire.ProtectionDenialRow(
              key.act().wire(), key.reason().wire(), key.land().wire(), row.getValue()));
    }
    var event =
        new StatsWire.ProtectionDenialsEvent(
            "protection_denials",
            eventId.toString(),
            now.toString(),
            windowStart.toString(),
            List.copyOf(wire));
    windowStart = now;
    return Optional.of(event);
  }
}
