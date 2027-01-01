package com.shepherdjerred.thestorm.mail.adapter.db;

import static com.shepherdjerred.thestorm.mail.adapter.db.generated.Tables.MAIL_ITEMS;
import static com.shepherdjerred.thestorm.mail.adapter.db.generated.Tables.MAIL_ITEM_RESTORATIONS;
import static com.shepherdjerred.thestorm.mail.adapter.db.generated.Tables.MAIL_MESSAGES;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.mail.app.ItemRestorations;
import com.shepherdjerred.thestorm.mail.app.Mail;
import com.shepherdjerred.thestorm.mail.app.MailNotices;
import com.shepherdjerred.thestorm.mail.domain.MailCopy;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

/** Writes the audit and the claimable message in the same database transaction. */
public final class JooqItemRestorations implements ItemRestorations {
  private final StormDatabase database;
  private final MailNotices notices;

  public JooqItemRestorations(StormDatabase database, MailNotices notices) {
    this.database = database;
    this.notices = notices;
  }

  @Override
  public CompletableFuture<Result<Status, String>> queue(Request request) {
    return database
        .write(dsl -> queue(dsl, request))
        .thenApply(result -> {
          if (result instanceof Result.Ok<Status, String>(var status) && status == Status.QUEUED) {
            notices.delivered(request.recipient());
          }
          return result;
        });
  }

  private static Result<Status, String> queue(org.jooq.DSLContext dsl, Request request) {
    var audit = MAIL_ITEM_RESTORATIONS;
    var ticket = request.issuance().ticket();
    var existing =
        dsl.select(MAIL_MESSAGES.OWNER_ID, MAIL_MESSAGES.DELIVERED, audit.REASON, MAIL_ITEMS.ITEM)
            .from(audit)
            .join(MAIL_MESSAGES)
            .on(MAIL_MESSAGES.MESSAGE_ID.eq(audit.MESSAGE_ID))
            .join(MAIL_ITEMS)
            .on(MAIL_ITEMS.MESSAGE_ID.eq(audit.MESSAGE_ID))
            .where(audit.IDEMPOTENCY_KEY.eq(ticket.key()))
            .fetchOne();
    if (existing != null) {
      if (!request.recipient().toString().equals(existing.get(MAIL_MESSAGES.OWNER_ID))
          || !ticket.reason().equals(existing.get(audit.REASON))
          || !Arrays.equals(request.replacement().item().bytes(), existing.get(MAIL_ITEMS.ITEM))) {
        return Result.err(MailCopy.restoreKeyConflict());
      }
      return Result.ok(
          existing.get(MAIL_MESSAGES.DELIVERED) == 1
              ? Status.ALREADY_CLAIMED
              : Status.ALREADY_QUEUED);
    }
    insert(dsl, request);
    return Result.ok(Status.QUEUED);
  }

  private static void insert(org.jooq.DSLContext dsl, Request request) {
    var issuance = request.issuance();
    var replacement = request.replacement();
    var message =
        new Mail.Message(
            request.messageId(),
            request.recipient(),
            MailCopy.restoreTitle(),
            Map.of("replacement", List.of(replacement.item())));
    JooqMail.insert(dsl, message, JooqMail.hash(message));
    var audit = MAIL_ITEM_RESTORATIONS;
    dsl.insertInto(audit)
        .set(audit.IDEMPOTENCY_KEY, issuance.ticket().key())
        .set(audit.MESSAGE_ID, message.id().toString())
        .set(audit.ISSUER_ID, issuance.staffId().toString())
        .set(audit.ITEM_SUMMARY, replacement.summary())
        .set(audit.REASON, issuance.ticket().reason())
        .set(audit.ISSUED_AT, issuance.at().toString())
        .execute();
  }
}
