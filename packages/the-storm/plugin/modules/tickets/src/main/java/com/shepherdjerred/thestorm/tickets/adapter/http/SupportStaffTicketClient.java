package com.shepherdjerred.thestorm.tickets.adapter.http;

import static com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.NATIVE_INTAKE;

import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.LegacyTicket;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.Receipt;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import com.shepherdjerred.thestorm.tickets.app.TicketService;
import com.shepherdjerred.thestorm.tickets.domain.CommentDraft;
import com.shepherdjerred.thestorm.tickets.domain.Ticket;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import com.shepherdjerred.thestorm.tickets.domain.Triage;
import java.net.URI;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import tools.jackson.databind.node.ObjectNode;

/** The separate Support staff client for the verified Paper workload. */
public final class SupportStaffTicketClient implements AutoCloseable {
  private static final String READ = "adapters.tsmcStaffRead";
  private static final String WRITE = "adapters.tsmcStaffWrite";
  private final SupportTicketTransport transport;
  private final Environment environment;
  private final TicketConfig settings;

  public record Case(Ticket ticket, Receipt receipt, Optional<String> owner) {}

  public record Comment(CommentDraft draft, String author, Instant at) {}

  public record MessageAuthor(Optional<UUID> playerId, String label) {}

  public record MessageContent(boolean staffOnly, String body, Instant at) {}

  public record Message(long id, int sequence, MessageAuthor author, MessageContent content) {}

  public record CaseDetail(Case ticket, List<Message> messages) {
    public CaseDetail {
      messages = List.copyOf(messages);
    }
  }

  public SupportStaffTicketClient(
      URI origin, String staffBearer, Environment environment, TicketConfig settings) {
    this.transport = new SupportTicketTransport(origin, staffBearer);
    this.environment = environment;
    this.settings = settings;
  }

  public CompletableFuture<List<Case>> queue() {
    return transport
        .query(
            READ,
            scope().put("view", "queue"),
            false,
            response -> SupportStaffTicketJson.queue(response, settings.serverId()))
        .thenApply(Optional::orElseThrow);
  }

  CompletableFuture<Optional<Receipt>> fileAgent(LegacyTicket reservation, TicketDraft draft) {
    if (!reservation.server().equals(settings.serverId())
        || !draft.reporter().equals(TicketService.SYSTEM_REPORTER)) {
      throw new IllegalArgumentException(
          "Agent ticket has a different Minecraft server or reporter");
    }
    return transport.mutate(
        NATIVE_INTAKE,
        SupportTicketJson.nativeFile(
            environment, reservation, TicketService.SYSTEM_REPORTER_NAME, draft),
        SupportTicketJson::receipt);
  }

  public CompletableFuture<Optional<CaseDetail>> view(long id) {
    return transport
        .query(
            READ,
            scope().put("view", "ticket").put("ticketNumber", id),
            false,
            response -> SupportStaffTicketJson.thread(response, settings.serverId(), id))
        .thenApply(Optional::orElseThrow);
  }

  public CompletableFuture<Receipt> handling(UUID request, Case current, Ticket updated) {
    if (updated.id() != current.ticket().id() || !updated.server().equals(settings.serverId())) {
      throw new IllegalArgumentException("Ticket change has a different Minecraft case");
    }
    var change =
        SupportTicketJson.JSON
            .createObjectNode()
            .put("type", "handling")
            .put("priority", updated.priority().id());
    if (updated.status() != current.ticket().status()) {
      change.put("status", updated.status().id());
    }
    if (!updated.claimer().equals(current.ticket().claimer())) {
      updated
          .claimer()
          .ifPresentOrElse(
              claimer -> change.put("claimer", claimer.toString()),
              () -> change.putNull("claimer"));
    }
    return mutate(request, current, change);
  }

  public CompletableFuture<Receipt> triage(UUID request, Case current, Triage triage) {
    var change =
        SupportTicketJson.JSON
            .createObjectNode()
            .put("type", "triage")
            .put("priority", triage.priority().id())
            .put("evidence", triage.evidence())
            .put("draftReply", triage.draftReply())
            .put("atMillis", triage.at().toEpochMilli());
    var duplicates = change.putArray("duplicateNumbers");
    triage.duplicateIds().forEach(id -> duplicates.add(id.longValue()));
    return mutate(request, current, change);
  }

  public CompletableFuture<Receipt> comment(UUID request, Case current, Comment comment) {
    var draft = comment.draft();
    var change =
        SupportTicketJson.JSON
            .createObjectNode()
            .put("type", "comment")
            .put("authorId", draft.author().toString())
            .put("staffOnly", draft.staffOnly())
            .put("body", draft.body())
            .put("author", comment.author())
            .put("atMillis", comment.at().toEpochMilli());
    return mutate(request, current, change);
  }

  private ObjectNode scope() {
    return SupportTicketJson.JSON
        .createObjectNode()
        .put("environment", environment.id())
        .put("server", settings.serverId());
  }

  private CompletableFuture<Receipt> mutate(UUID request, Case current, ObjectNode change) {
    if (!current.ticket().server().equals(settings.serverId())) {
      throw new IllegalArgumentException("Ticket change has a different Minecraft server");
    }
    var receipt = current.receipt();
    var payload =
        scope()
            .put("id", receipt.id().value())
            .put("ticketNumber", current.ticket().id())
            .put("requestId", request.toString())
            .put("expectedRevision", receipt.revision())
            .set("change", change);
    return transport.mutate(
        WRITE,
        payload,
        response -> {
          var updated = SupportTicketJson.receipt(response).orElseThrow(SupportTicketJson::invalid);
          if (!updated.id().equals(receipt.id()) || updated.revision() != receipt.revision() + 1) {
            throw SupportTicketJson.invalid();
          }
          return updated;
        });
  }

  @Override
  public void close() {
    transport.close();
  }
}
