package com.shepherdjerred.thestorm.tickets.adapter.db;

import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_EXPORT_FENCE;
import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_SUPPORT_AUTHORITY;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.tickets.adapter.db.generated.tables.records.TicketSupportAuthorityRecord;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.Reconciliation;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketWriter;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** Durable proof that a frozen server's reviewed import links have been applied. */
public final class SupportTicketAuthority {
  private SupportTicketAuthority() {}

  record ReviewedReceipt(Environment environment, UUID run, String digest, Reconciliation links) {}

  public static CompletableFuture<Optional<SupportTicketWriter>> writer(
      StormDatabase database, String server) {
    return database.read(dsl ->
        dsl.selectFrom(TICKET_SUPPORT_AUTHORITY)
            .where(TICKET_SUPPORT_AUTHORITY.SERVER.eq(server))
            .fetchOptional()
            .map(row -> {
              if (authority(dsl, server).isEmpty()) {
                throw new IllegalStateException(
                    "The Support ticket authority lost its export fence");
              }
              return new SupportTicketWriter(row.getEnvironment(), server);
            }));
  }

  static boolean authorize(DSLContext dsl, ReviewedReceipt receipt) {
    var environment = receipt.environment();
    var run = receipt.run();
    var digest = receipt.digest();
    var reviewed = receipt.links();
    var server = reviewed.server();
    if (!dsl.fetchExists(
        TICKET_EXPORT_FENCE,
        TICKET_EXPORT_FENCE.SERVER.eq(server).and(TICKET_EXPORT_FENCE.RUN_ID.eq(run.toString())))) {
      throw new IllegalStateException("Support authority requires the exact active export fence");
    }
    var existing = authority(dsl, server);
    if (existing.isPresent()) {
      var row = existing.orElseThrow();
      if (row.getEnvironment().equals(environment.id())
          && row.getRunId().equals(run.toString())
          && row.getReceiptDigest().equals(digest)) {
        return false;
      }
      throw new IllegalStateException("Support authority belongs to another reviewed receipt");
    }
    JooqSupportTicketLinks.requireReconciled(dsl, reviewed);
    dsl.insertInto(TICKET_SUPPORT_AUTHORITY)
        .set(TICKET_SUPPORT_AUTHORITY.SERVER, server)
        .set(TICKET_SUPPORT_AUTHORITY.ENVIRONMENT, environment.id())
        .set(TICKET_SUPPORT_AUTHORITY.RUN_ID, run.toString())
        .set(TICKET_SUPPORT_AUTHORITY.RECEIPT_DIGEST, digest)
        .execute();
    return true;
  }

  static void require(DSLContext dsl, Environment environment, String server) {
    var authority = authority(dsl, server);
    if (authority.isEmpty() || !authority.orElseThrow().getEnvironment().equals(environment.id())) {
      throw new IllegalStateException(
          "Support is not authoritative for this ticket environment and server");
    }
  }

  static void requireReviewed(DSLContext dsl, ReviewedReceipt receipt) {
    var server = receipt.links().server();
    var row =
        authority(dsl, server)
            .orElseThrow(() ->
                new IllegalStateException("Support authority requires the active export fence"));
    if (!row.getEnvironment().equals(receipt.environment().id())
        || !row.getRunId().equals(receipt.run().toString())
        || !row.getReceiptDigest().equals(receipt.digest())) {
      throw new IllegalStateException("Support authority belongs to another reviewed receipt");
    }
  }

  private static Optional<TicketSupportAuthorityRecord> authority(DSLContext dsl, String server) {
    return dsl.select(TICKET_SUPPORT_AUTHORITY.fields())
        .from(TICKET_SUPPORT_AUTHORITY)
        .join(TICKET_EXPORT_FENCE)
        .on(TICKET_EXPORT_FENCE.SERVER.eq(TICKET_SUPPORT_AUTHORITY.SERVER))
        .and(TICKET_EXPORT_FENCE.RUN_ID.eq(TICKET_SUPPORT_AUTHORITY.RUN_ID))
        .where(TICKET_SUPPORT_AUTHORITY.SERVER.eq(server))
        .fetchOptionalInto(TICKET_SUPPORT_AUTHORITY);
  }
}
