package com.shepherdjerred.thestorm.tickets.app;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseId;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseThread;
import com.shepherdjerred.thestorm.tickets.domain.Ticket;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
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

  /** The source identity and Support receipt supplied by the staged import. */
  record StagedLink(LegacyTicket ticket, UUID submissionId, CaseId caseId) {
    public StagedLink {
      if (!ticket.submissionId().equals(submissionId)) {
        throw new IllegalArgumentException("Support receipt has a different legacy identity");
      }
    }
  }

  /** The full staged ticket set for a single server. */
  record Reconciliation(String server, List<StagedLink> links) {
    public Reconciliation {
      TicketConfig.validateServerId(server);
      links = List.copyOf(links);
      var tickets = new HashSet<LegacyTicket>();
      var cases = new HashSet<CaseId>();
      for (var link : links) {
        if (!server.equals(link.ticket().server())) {
          throw new IllegalArgumentException("Staged Support link belongs to another server");
        }
        if (!tickets.add(link.ticket()) || !cases.add(link.caseId())) {
          throw new IllegalArgumentException("Staged Support links must be one-to-one");
        }
      }
    }
  }

  /** Finds an exact incarnation of a number. Callers must authorize requester access separately. */
  CompletableFuture<Optional<CaseThread>> find(LegacyTicket ticket);

  /** Reserves a Minecraft number for one persistent source submission. */
  CompletableFuture<LegacyTicket> reserve(String server, UUID submission, Instant createdAt);

  /** Records the Support receipt for a new native reservation. */
  CompletableFuture<CaseThread> linkReserved(LegacyTicket ticket, CaseId remote);

  /** Records a reconciled import receipt. Repeating the same link is safe. */
  CompletableFuture<CaseThread> link(LegacyTicket ticket, CaseId remote);

  /** Checks the staged links against SQLite without writing to it. */
  CompletableFuture<Reconciliation> preview(Reconciliation staged);

  /** Rechecks the current ticket set and stores all links in one transaction. */
  CompletableFuture<List<CaseThread>> reconcile(Reconciliation reviewed);
}
