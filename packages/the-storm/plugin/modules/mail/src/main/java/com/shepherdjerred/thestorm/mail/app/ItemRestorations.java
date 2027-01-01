package com.shepherdjerred.thestorm.mail.app;

import com.shepherdjerred.thestorm.core.result.Result;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Staff-issued replacement items delivered through the ordinary reward mailbox. */
public interface ItemRestorations {
  record Ticket(String key, String reason) {
    public Ticket {
      reason = reason.strip();
      if (!valid(key, reason)) {
        throw new IllegalArgumentException("invalid restoration key or reason");
      }
    }

    public static boolean valid(String key, String reason) {
      return key.matches("[a-z0-9][a-z0-9_-]{0,63}")
          && !reason.isBlank()
          && reason.strip().length() <= 500;
    }
  }

  record Issuance(UUID staffId, Ticket ticket, Instant at) {}

  record Replacement(MailItem item, String summary) {}

  record Request(UUID messageId, UUID recipient, Issuance issuance, Replacement replacement) {}

  enum Status {
    QUEUED,
    ALREADY_QUEUED,
    ALREADY_CLAIMED
  }

  /** A key is global. Exact retries preserve the original issuer, timestamp and delivery. */
  CompletableFuture<Result<Status, String>> queue(Request request);
}
