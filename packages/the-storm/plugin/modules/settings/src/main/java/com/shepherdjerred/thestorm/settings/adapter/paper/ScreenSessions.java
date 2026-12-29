package com.shepherdjerred.thestorm.settings.adapter.paper;

import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** One main-thread view per player. Every button, including Back, shares the same ticket. */
final class ScreenSessions {
  static final Duration LIFETIME = Duration.ofMinutes(2);

  record Ticket(UUID viewer, long id, Instant expires) {}

  private final InstantSource time;
  private final Map<UUID, Ticket> current = new HashMap<>();
  private long next;

  ScreenSessions(InstantSource time) {
    this.time = time;
  }

  Ticket begin(UUID viewer) {
    var ticket = new Ticket(viewer, ++next, time.instant().plus(LIFETIME));
    current.put(viewer, ticket);
    return ticket;
  }

  boolean consume(UUID viewer, Ticket ticket) {
    return ticket.viewer().equals(viewer)
        && current.remove(viewer, ticket)
        && time.instant().isBefore(ticket.expires());
  }

  void forget(UUID viewer) {
    current.remove(viewer);
  }

  void clear() {
    current.clear();
  }
}
