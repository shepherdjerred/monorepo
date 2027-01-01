package com.shepherdjerred.thestorm.tickets.adapter.db;

import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET;
import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_SUPPORT_LINK;
import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_SUPPORT_SUBMISSION;
import static java.util.stream.Collectors.toUnmodifiableSet;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseId;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseThread;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.Condition;
import org.jooq.DSLContext;

/** Stores only the local record identity and the assigned Support case ID. */
public final class JooqSupportTicketLinks implements SupportTicketLinks {

  private final StormDatabase database;

  public JooqSupportTicketLinks(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Optional<CaseThread>> find(LegacyTicket ticket) {
    return database.read(dsl ->
        dsl.selectFrom(TICKET_SUPPORT_LINK)
            .where(matches(ticket))
            .fetchOptional()
            .map(row -> new CaseThread(new CaseId(row.getCaseId()), ticket.submissionId())));
  }

  @Override
  public CompletableFuture<LegacyTicket> reserve(
      String server, UUID submission, Instant createdAt) {
    TicketConfig.validateServerId(server);
    return database.write(dsl -> {
      var existing =
          dsl.selectFrom(TICKET_SUPPORT_SUBMISSION)
              .where(TICKET_SUPPORT_SUBMISSION.SERVER.eq(server))
              .and(TICKET_SUPPORT_SUBMISSION.SUBMISSION_ID.eq(submission.toString()))
              .fetchOptional();
      if (existing.isPresent()) {
        var row = existing.orElseThrow();
        return new LegacyTicket(server, row.getLegacyId(), row.getLegacyCreatedMs());
      }
      var id = JooqTicketStore.nextId(dsl, "ticket");
      var createdMillis = createdAt.toEpochMilli();
      dsl.insertInto(TICKET_SUPPORT_SUBMISSION)
          .set(TICKET_SUPPORT_SUBMISSION.SERVER, server)
          .set(TICKET_SUPPORT_SUBMISSION.SUBMISSION_ID, submission.toString())
          .set(TICKET_SUPPORT_SUBMISSION.LEGACY_ID, id)
          .set(TICKET_SUPPORT_SUBMISSION.LEGACY_CREATED_MS, createdMillis)
          .execute();
      return new LegacyTicket(server, id, createdMillis);
    });
  }

  @Override
  public CompletableFuture<CaseThread> link(LegacyTicket ticket, CaseId remote) {
    return database.write(dsl -> {
      var original =
          dsl.fetchExists(
              TICKET,
              TICKET
                  .SERVER
                  .eq(ticket.server())
                  .and(TICKET.ID.eq(ticket.number()))
                  .and(TICKET.CREATED_MS.eq(ticket.createdMillis())));
      if (!original) {
        throw new IllegalStateException("Legacy ticket changed before the Support link was saved");
      }
      return store(dsl, ticket, remote);
    });
  }

  @Override
  public CompletableFuture<CaseThread> linkReserved(LegacyTicket ticket, CaseId remote) {
    return database.write(dsl -> {
      if (!dsl.fetchExists(
          TICKET_SUPPORT_SUBMISSION,
          TICKET_SUPPORT_SUBMISSION
              .SERVER
              .eq(ticket.server())
              .and(TICKET_SUPPORT_SUBMISSION.LEGACY_ID.eq(ticket.number()))
              .and(TICKET_SUPPORT_SUBMISSION.LEGACY_CREATED_MS.eq(ticket.createdMillis())))) {
        throw new IllegalStateException("Support case receipt has no matching ticket reservation");
      }
      return store(dsl, ticket, remote);
    });
  }

  @Override
  public CompletableFuture<Reconciliation> preview(Reconciliation staged) {
    return database.read(dsl ->
        dsl.transactionResult(configuration -> {
          checkReconciliation(configuration.dsl(), staged);
          return staged;
        }));
  }

  @Override
  public CompletableFuture<List<CaseThread>> reconcile(Reconciliation reviewed) {
    return database.write(dsl -> {
      checkReconciliation(dsl, reviewed);
      return reviewed.links().stream()
          .map(link -> store(dsl, link.ticket(), link.caseId()))
          .toList();
    });
  }

  static void checkReconciliation(DSLContext dsl, Reconciliation staged) {
    var originals = originals(dsl, staged.server());
    var expected = staged.links().stream().map(StagedLink::ticket).collect(toUnmodifiableSet());
    if (!originals.equals(expected)) {
      throw new IllegalStateException(
          "Staged Support links do not match the server's current tickets");
    }
    for (var link : staged.links()) {
      var alias = matches(link.ticket());
      var remote = TICKET_SUPPORT_LINK.CASE_ID.eq(link.caseId().value());
      if (dsl.fetchExists(
          TICKET_SUPPORT_LINK, alias.and(remote.not()).or(remote.and(alias.not())))) {
        throw new IllegalStateException("A staged Support link conflicts with an existing link");
      }
    }
  }

  static void requireReconciled(DSLContext dsl, Reconciliation reviewed) {
    checkReconciliation(dsl, reviewed);
    requireStoredLinks(dsl, reviewed);
  }

  static Set<LegacyTicket> originals(DSLContext dsl, String server) {
    return dsl.select(TICKET.ID, TICKET.CREATED_MS)
        .from(TICKET)
        .where(TICKET.SERVER.eq(server))
        .fetchSet(row -> new LegacyTicket(server, row.value1(), row.value2()));
  }

  static void requireStoredLinks(DSLContext dsl, Reconciliation reviewed) {
    for (var link : reviewed.links()) {
      if (!dsl.fetchExists(
          TICKET_SUPPORT_LINK,
          matches(link.ticket()).and(TICKET_SUPPORT_LINK.CASE_ID.eq(link.caseId().value())))) {
        throw new IllegalStateException(
            "Apply the reviewed Support links before declaring authority");
      }
    }
  }

  private static CaseThread store(DSLContext dsl, LegacyTicket ticket, CaseId remote) {
    dsl.insertInto(TICKET_SUPPORT_LINK)
        .set(TICKET_SUPPORT_LINK.SERVER, ticket.server())
        .set(TICKET_SUPPORT_LINK.LEGACY_ID, ticket.number())
        .set(TICKET_SUPPORT_LINK.LEGACY_CREATED_MS, ticket.createdMillis())
        .set(TICKET_SUPPORT_LINK.CASE_ID, remote.value())
        .onConflict(
            TICKET_SUPPORT_LINK.SERVER,
            TICKET_SUPPORT_LINK.LEGACY_ID,
            TICKET_SUPPORT_LINK.LEGACY_CREATED_MS)
        .doNothing()
        .execute();
    var stored = dsl.selectFrom(TICKET_SUPPORT_LINK).where(matches(ticket)).fetchSingle();
    if (!stored.getCaseId().equals(remote.value())) {
      throw new IllegalStateException("Legacy ticket already has a different Support case");
    }
    return new CaseThread(remote, ticket.submissionId());
  }

  private static Condition matches(LegacyTicket ticket) {
    return TICKET_SUPPORT_LINK
        .SERVER
        .eq(ticket.server())
        .and(TICKET_SUPPORT_LINK.LEGACY_ID.eq(ticket.number()))
        .and(TICKET_SUPPORT_LINK.LEGACY_CREATED_MS.eq(ticket.createdMillis()));
  }
}
