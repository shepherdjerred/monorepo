package com.shepherdjerred.thestorm.tickets.app;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseId;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseThread;
import com.shepherdjerred.thestorm.tickets.domain.Ticket;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Durable links between a legacy ticket's original identity and its Support conversation. */
public interface SupportTicketLinks {

  record LegacyTicket(String server, int number, long createdMillis) {
    public static LegacyTicket from(Ticket ticket) {
      return new LegacyTicket(
          ticket.server(), Math.toIntExact(ticket.id()), ticket.createdAt().toEpochMilli());
    }

    /** Keep the same source identity on every import attempt for this original ticket. */
    public UUID submissionId() {
      var key = "tsmc:legacy:" + server + ":" + number + ":" + createdMillis;
      return UUID.nameUUIDFromBytes(key.getBytes(UTF_8));
    }
  }

  /** Finds an exact incarnation of a number. Callers must authorize requester access separately. */
  CompletableFuture<Optional<CaseThread>> find(LegacyTicket ticket);

  /** Records a reconciled import receipt. Repeating the same link is safe. */
  CompletableFuture<CaseThread> link(LegacyTicket ticket, CaseId remote);
}
