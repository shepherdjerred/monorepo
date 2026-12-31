package com.shepherdjerred.thestorm.tickets.adapter.http;

import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.LegacyTicket;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import com.shepherdjerred.thestorm.tickets.domain.CommentDraft;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import java.net.URI;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import tools.jackson.databind.node.ObjectNode;

/** HTTP adapter for the scoped Support requester API. All network calls are asynchronous. */
public final class SupportTicketClient implements SupportTickets, AutoCloseable {
  private static final String INTAKE = "adapters.ingest";
  static final String NATIVE_INTAKE = "adapters.tsmcNativeIntake";
  private static final String HISTORY = "adapters.history";
  private static final String DETAIL = "adapters.get";
  private final SupportTicketTransport transport;
  private final Environment environment;
  private final TicketConfig settings;

  public enum Environment {
    PRODUCTION("prod"),
    BETA("beta");

    private final String id;

    Environment(String id) {
      this.id = id;
    }

    public String id() {
      return id;
    }
  }

  /**
   * {@code bearer} must be provisioned for this environment's TSMC Minecraft adapter. It is held
   * only by this server-side client.
   */
  public SupportTicketClient(
      URI origin, String bearer, Environment environment, TicketConfig settings) {
    this.transport = new SupportTicketTransport(origin, bearer);
    this.environment = environment;
    this.settings = settings;
  }

  @Override
  public CompletableFuture<Optional<Receipt>> file(
      UUID submissionId, String playerName, TicketDraft draft) {
    var scope = requesterScope(draft.reporter());
    scope
        .put("requester", playerName)
        .put("eventId", sourceKey("ticket", submissionId))
        .put("conversationId", conversation(submissionId))
        .put("title", "Minecraft ticket · " + draft.category().id())
        .put("body", draft.summary())
        .put("kind", draft.category() == TicketCategory.FEEDBACK ? "idea" : "question");
    var context =
        scope
            .putObject("context")
            .put("server", settings.serverId())
            .put("category", draft.category().id());
    draft
        .location()
        .ifPresent(location ->
            context.put(
                "location",
                location.world() + " " + location.x() + " " + location.y() + " " + location.z()));
    return submit(scope);
  }

  CompletableFuture<Optional<Receipt>> fileReserved(
      LegacyTicket reservation, String requester, TicketDraft draft) {
    if (!reservation.server().equals(serverId())) {
      throw new IllegalArgumentException("Ticket reservation has a different Minecraft server");
    }
    return transport.mutate(
        NATIVE_INTAKE,
        SupportTicketJson.nativeFile(environment, reservation, requester, draft),
        SupportTicketJson::receipt);
  }

  String serverId() {
    return settings.serverId();
  }

  @Override
  public CompletableFuture<List<Case>> history(UUID playerId) {
    return transport
        .query(HISTORY, requesterScope(playerId), false, SupportTicketJson::history)
        .thenApply(Optional::orElseThrow);
  }

  @Override
  public CompletableFuture<Optional<Case>> view(UUID playerId, CaseId caseId) {
    return transport.query(
        DETAIL,
        requesterScope(playerId).put("id", caseId.value()),
        true,
        row -> {
          var result = SupportTicketJson.ticket(row);
          if (!result.id().equals(caseId)) throw SupportTicketJson.invalid();
          return result;
        });
  }

  @Override
  public CompletableFuture<Optional<Receipt>> followUp(
      UUID eventId, PlayerIdentity player, CaseThread thread, String text) {
    var draft = new CommentDraft(player.id(), false, text);
    return submit(
        requesterScope(player.id())
            .put("requester", player.name())
            .put("eventId", sourceKey("comment", eventId))
            .put("caseId", thread.id().value())
            .put("conversationId", conversation(thread.submissionId()))
            .put("title", "Minecraft ticket update")
            .put("body", draft.body()));
  }

  private String conversation(UUID submissionId) {
    return "tsmc:" + sourceKey("ticket", submissionId);
  }

  private String sourceKey(String kind, UUID id) {
    return settings.serverId() + ":" + kind + ":" + id;
  }

  private ObjectNode requesterScope(UUID playerId) {
    return SupportTicketJson.JSON
        .createObjectNode()
        .put("product", "tsmc")
        .put("channel", "minecraft")
        .put("environment", environment.id())
        .put("requesterId", settings.serverId() + ":" + playerId);
  }

  private CompletableFuture<Optional<Receipt>> submit(ObjectNode input) {
    return transport.mutate(INTAKE, input, SupportTicketJson::receipt);
  }

  @Override
  public void close() {
    transport.close();
  }
}
