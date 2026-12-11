package com.shepherdjerred.thestorm.tickets.adapter.paper;

import com.shepherdjerred.thestorm.tickets.app.TicketService;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;

/**
 * Who a ticket line names. The agent's own reporter is the server, shown as {@value #SYSTEM}; every
 * other id was resolved by {@code PlayerNames}, so no line ever shows a raw id.
 */
final class TicketNames {

  /** How the agent's {@link TicketService#SYSTEM_REPORTER} reads to players and staff. */
  static final String SYSTEM = TicketService.SYSTEM_REPORTER_NAME;

  private TicketNames() {}

  static boolean isSystem(UUID id) {
    return id.equals(TicketService.SYSTEM_REPORTER);
  }

  /** Names over {@code resolved}, which must hold every non-system id the caller renders. */
  static Function<UUID, String> of(Map<UUID, String> resolved) {
    return id -> {
      if (isSystem(id)) {
        return SYSTEM;
      }
      var name = resolved.get(id);
      if (name == null) {
        throw new IllegalStateException("Ticket player " + id + " was not named before rendering");
      }
      return name;
    };
  }
}
