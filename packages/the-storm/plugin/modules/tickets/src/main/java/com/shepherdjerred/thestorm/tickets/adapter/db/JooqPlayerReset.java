package com.shepherdjerred.thestorm.tickets.adapter.db;

import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET;
import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_COMMENT;
import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_SUPPORT_ERASURE;
import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_TRIAGE;
import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_TRIAGE_DUPLICATE;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketResetClient;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;

/** Tickets and authored follow-ups belonging to one player. */
public final class JooqPlayerReset {

  private final StormDatabase database;

  public JooqPlayerReset(StormDatabase database) {
    this.database = database;
  }

  public CompletableFuture<Void> reset(UUID player) {
    return database
        .write(dsl -> {
          erase(dsl, DSL.noCondition(), player.toString());
          return true;
        })
        .thenAccept(ignored -> {});
  }

  /** Deletes retained ticket and decision records after Support confirms the same subject reset. */
  public CompletableFuture<Void> resetRetained(
      SupportTicketResetClient support, UUID player, RetainedDecisions decisions) {
    return database
        .read(dsl -> {
          SupportTicketAuthority.require(dsl, support.environment(), support.serverId());
          return player;
        })
        .thenCompose(support::reset)
        .thenCompose(ignored ->
            database.write(dsl -> {
              var server = support.serverId();
              var subject = player.toString();
              SupportTicketAuthority.require(dsl, support.environment(), server);
              eraseRetained(dsl, server, subject, () -> decisions.erase(dsl, server, player));
              return true;
            }))
        .thenAccept(ignored -> {});
  }

  static void eraseRetained(
      DSLContext dsl, String server, String subject, Runnable eraseDecisions) {
    dsl.insertInto(TICKET_SUPPORT_ERASURE)
        .set(TICKET_SUPPORT_ERASURE.SERVER, server)
        .set(TICKET_SUPPORT_ERASURE.PLAYER_ID, subject)
        .execute();
    eraseDecisions.run();
    erase(dsl, TICKET.SERVER.eq(server), subject);
    dsl.deleteFrom(TICKET_SUPPORT_ERASURE)
        .where(TICKET_SUPPORT_ERASURE.SERVER.eq(server))
        .execute();
  }

  private static void erase(DSLContext dsl, Condition scope, String subject) {
    var scopedTickets = dsl.select(TICKET.ID).from(TICKET).where(scope);
    var owned = scope.and(TICKET.REPORTER.eq(subject));
    var tickets = dsl.select(TICKET.ID).from(TICKET).where(owned);
    dsl.deleteFrom(TICKET_TRIAGE_DUPLICATE)
        .where(TICKET_TRIAGE_DUPLICATE.TICKET_ID.in(scopedTickets))
        .and(
            TICKET_TRIAGE_DUPLICATE
                .TICKET_ID
                .in(tickets)
                .or(TICKET_TRIAGE_DUPLICATE.DUPLICATE_ID.in(tickets)))
        .execute();
    dsl.deleteFrom(TICKET_TRIAGE).where(TICKET_TRIAGE.TICKET_ID.in(tickets)).execute();
    dsl.deleteFrom(TICKET_COMMENT)
        .where(TICKET_COMMENT.TICKET_ID.in(scopedTickets))
        .and(TICKET_COMMENT.AUTHOR.eq(subject).or(TICKET_COMMENT.TICKET_ID.in(tickets)))
        .execute();
    dsl.update(TICKET)
        .setNull(TICKET.CLAIMER)
        .where(scope)
        .and(TICKET.CLAIMER.eq(subject))
        .execute();
    dsl.deleteFrom(TICKET).where(owned).execute();
  }

  @FunctionalInterface
  public interface RetainedDecisions {
    void erase(DSLContext transaction, String server, UUID player);
  }
}
