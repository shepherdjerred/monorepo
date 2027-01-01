package com.shepherdjerred.thestorm.tickets.adapter.db;

import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET;
import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_TRIAGE_DUPLICATE;
import static java.util.stream.Collectors.toUnmodifiableSet;

import com.shepherdjerred.thestorm.tickets.adapter.db.SupportTicketAuthority.ReviewedReceipt;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.StagedLink;
import org.jooq.DSLContext;

/** Removes only the legacy ticket content covered by an authorized Support receipt. */
final class SupportTicketRetirement {
  private SupportTicketRetirement() {}

  static int preview(DSLContext dsl, ReviewedReceipt receipt) {
    SupportTicketAuthority.requireReviewed(dsl, receipt);
    var reviewed = receipt.links();
    var originals = JooqSupportTicketLinks.originals(dsl, reviewed.server());
    var imported = reviewed.links().stream().map(StagedLink::ticket).collect(toUnmodifiableSet());
    if (!imported.containsAll(originals)) {
      throw new IllegalStateException(
          "A retained ticket is missing from the reviewed Support receipt");
    }
    JooqSupportTicketLinks.requireStoredLinks(dsl, reviewed);
    rejectIncomingDuplicates(dsl, reviewed.server());
    return originals.size();
  }

  static int retire(DSLContext dsl, ReviewedReceipt receipt) {
    var count = preview(dsl, receipt);
    if (count == 0) {
      return 0;
    }
    // Overwrite the SQLite cells released by the operation.
    dsl.execute("PRAGMA secure_delete = ON");
    var server = receipt.links().server();
    var reporters =
        dsl.selectDistinct(TICKET.REPORTER)
            .from(TICKET)
            .where(TICKET.SERVER.eq(server))
            .fetch(TICKET.REPORTER);
    for (var reporter : reporters) {
      JooqPlayerReset.eraseRetained(dsl, server, reporter, () -> {});
    }
    if (dsl.fetchExists(TICKET, TICKET.SERVER.eq(server))) {
      throw new IllegalStateException("Retirement did not remove all reviewed legacy tickets");
    }
    return count;
  }

  private static void rejectIncomingDuplicates(DSLContext dsl, String server) {
    var owned = dsl.select(TICKET.ID).from(TICKET).where(TICKET.SERVER.eq(server));
    var others = dsl.select(TICKET.ID).from(TICKET).where(TICKET.SERVER.ne(server));
    if (dsl.fetchExists(
        TICKET_TRIAGE_DUPLICATE,
        TICKET_TRIAGE_DUPLICATE
            .DUPLICATE_ID
            .in(owned)
            .and(TICKET_TRIAGE_DUPLICATE.TICKET_ID.in(others)))) {
      throw new IllegalStateException("Another server has a triage reference to a retained ticket");
    }
  }
}
