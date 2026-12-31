package com.shepherdjerred.thestorm.tickets.adapter.http;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportStaffTicketClient.CaseDetail;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportStaffTicketClient.Message;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.LegacyTicket;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseThread;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.PlayerIdentity;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.Receipt;
import com.shepherdjerred.thestorm.tickets.app.TicketService;
import com.shepherdjerred.thestorm.tickets.app.TicketStore;
import com.shepherdjerred.thestorm.tickets.domain.CommentDraft;
import com.shepherdjerred.thestorm.tickets.domain.Ticket;
import com.shepherdjerred.thestorm.tickets.domain.TicketComment;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import com.shepherdjerred.thestorm.tickets.domain.TicketFilter;
import com.shepherdjerred.thestorm.tickets.domain.Triage;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

/** Stores Paper ticket content in Support, with local reservation of the displayed number. */
public final class SupportTicketStore implements TicketStore, AutoCloseable {
  private static final UUID SUPPORT_OPERATOR =
      UUID.nameUUIDFromBytes("thestorm:support".getBytes(UTF_8));
  private final Clients clients;
  private final SupportTicketLinks links;
  private final PlayerNames names;
  private final Supplier<UUID> requests;

  public record Clients(SupportTicketClient requester, SupportStaffTicketClient staff) {}

  public SupportTicketStore(
      Clients clients, SupportTicketLinks links, PlayerNames names, Supplier<UUID> requests) {
    this.clients = clients;
    this.links = links;
    this.names = names;
    this.requests = requests;
  }

  @Override
  public CompletableFuture<Ticket> insert(TicketDraft draft, Instant at) {
    var server = clients.requester().serverId();
    return links
        .reserve(server, requests.get(), at)
        .thenCompose(reservation ->
            file(reservation, draft)
                .thenCompose(receipt -> {
                  var confirmed =
                      receipt.orElseThrow(
                          () -> new IllegalStateException("The Support ticket was erased"));
                  return links.linkReserved(reservation, confirmed.id());
                })
                .thenApply(ignored ->
                    Ticket.open(
                        reservation.number(),
                        draft,
                        Instant.ofEpochMilli(reservation.createdMillis()),
                        server)));
  }

  private CompletableFuture<Optional<Receipt>> file(LegacyTicket reservation, TicketDraft draft) {
    if (draft.reporter().equals(TicketService.SYSTEM_REPORTER)) {
      return clients.staff().fileAgent(reservation, draft);
    }
    return names
        .accountName(draft.reporter())
        .thenCompose(name -> clients.requester().fileReserved(reservation, name, draft));
  }

  @Override
  public CompletableFuture<Optional<Ticket>> find(long id) {
    return clients.staff().view(id).thenApply(detail -> detail.map(item -> item.ticket().ticket()));
  }

  @Override
  public CompletableFuture<List<Ticket>> list(TicketFilter filter) {
    return clients
        .staff()
        .queue()
        .thenApply(cases ->
            cases.stream()
                .map(SupportStaffTicketClient.Case::ticket)
                .filter(filter::matches)
                .toList());
  }

  @Override
  public CompletableFuture<Void> save(Ticket ticket) {
    return requireCase(ticket.id())
        .thenCompose(detail -> clients.staff().handling(requests.get(), detail.ticket(), ticket))
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<TicketComment> addComment(
      long ticketId, CommentDraft draft, Instant at) {
    return requireCase(ticketId)
        .thenCompose(detail -> post(detail, draft, at))
        .thenCompose(receipt ->
            requireCase(ticketId)
                .thenApply(detail ->
                    detail.messages().stream()
                        .filter(message -> message.sequence() == receipt.revision())
                        .findFirst()
                        .map(SupportTicketStore::comment)
                        .orElseThrow(
                            () -> new IllegalStateException("The Support comment was erased"))));
  }

  private CompletableFuture<Receipt> post(CaseDetail detail, CommentDraft draft, Instant at) {
    var ticket = detail.ticket().ticket();
    var request = requests.get();
    if (!draft.staffOnly()
        && draft.author().equals(ticket.reporter())
        && !draft.author().equals(TicketService.SYSTEM_REPORTER)) {
      var thread =
          new CaseThread(detail.ticket().receipt().id(), LegacyTicket.from(ticket).submissionId());
      return names
          .accountName(draft.author())
          .thenCompose(name ->
              clients
                  .requester()
                  .followUp(
                      request, new PlayerIdentity(draft.author(), name), thread, draft.body()))
          .thenApply(receipt ->
              receipt.orElseThrow(
                  () -> new IllegalStateException("The Support ticket was erased")));
    }
    var author =
        draft.author().equals(TicketService.SYSTEM_REPORTER)
            ? CompletableFuture.completedFuture(TicketService.SYSTEM_REPORTER_NAME)
            : names.accountName(draft.author());
    return author.thenCompose(name ->
        clients
            .staff()
            .comment(
                request, detail.ticket(), new SupportStaffTicketClient.Comment(draft, name, at)));
  }

  @Override
  public CompletableFuture<List<TicketComment>> comments(long ticketId) {
    return clients
        .staff()
        .view(ticketId)
        .thenApply(detail ->
            detail.stream()
                .flatMap(item -> item.messages().stream())
                .map(SupportTicketStore::comment)
                .toList());
  }

  @Override
  public CompletableFuture<Void> saveTriage(long ticketId, Triage triage) {
    return requireCase(ticketId)
        .thenCompose(detail -> clients.staff().triage(requests.get(), detail.ticket(), triage))
        .thenAccept(ignored -> {});
  }

  private CompletableFuture<CaseDetail> requireCase(long id) {
    return clients
        .staff()
        .view(id)
        .thenApply(detail ->
            detail.orElseThrow(
                () -> new IllegalStateException("The Support ticket could not be found")));
  }

  private static TicketComment comment(Message message) {
    var author = message.author();
    var content = message.content();
    return new TicketComment(
        message.id(),
        author.playerId().orElse(SUPPORT_OPERATOR),
        content.staffOnly(),
        content.body(),
        content.at(),
        author.playerId().isPresent() ? Optional.empty() : Optional.of(author.label()));
  }

  @Override
  public void close() {
    try {
      clients.requester().close();
    } finally {
      clients.staff().close();
    }
  }
}
