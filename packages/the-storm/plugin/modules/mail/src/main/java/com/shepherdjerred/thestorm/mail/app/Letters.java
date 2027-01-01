package com.shepherdjerred.thestorm.mail.app;

import com.shepherdjerred.thestorm.core.result.Result;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Text letters have their own lifecycle and never alter item-delivery receipts. */
public interface Letters {

  /** The sender of letters the server itself writes, such as a welcome back. */
  UUID SERVER = new UUID(0, 0);

  record Letter(
      UUID id,
      UUID sender,
      String senderName,
      UUID recipient,
      String text,
      Instant sentAt,
      boolean read) {}

  record Limits(int maxLength, int intervalSeconds, int inboxLimit) {
    public Limits {
      if (maxLength < 1 || intervalSeconds < 1 || inboxLimit < 1)
        throw new IllegalArgumentException("invalid letter limits");
    }
  }

  CompletableFuture<Result<UUID, String>> send(Letter letter, Limits limits);

  /** Who a batch reached: the recipients written to and those whose mailbox had no room. */
  record Delivery(List<UUID> delivered, List<UUID> mailboxFull) {}

  /**
   * Writes one letter per entry of {@code letters} in a single transaction. All entries share the
   * sender, text and time and have distinct recipients other than the sender. The sender's send
   * interval is applied once for the whole batch, so a batch counts as one letter, and each mailbox
   * is checked for room on its own: a full mailbox is reported in {@link Delivery#mailboxFull} and
   * the others are still written. An error means nothing was written.
   */
  CompletableFuture<Result<Delivery, String>> sendMany(List<Letter> letters, Limits limits);

  /**
   * Posts a letter from {@link #SERVER} under the same length and mailbox limits as {@link #send},
   * without the per-sender interval, since the server writes to many players at once. Retrying a
   * post with the same letter id and recipient returns the existing receipt, even if the recipient
   * has deleted the letter.
   */
  CompletableFuture<Result<UUID, String>> post(Letter letter, Limits limits);

  /** Posts one delivery per announcement ID and recipient, including pre-existing deliveries. */
  @FunctionalInterface
  interface UpdatePosts {
    CompletableFuture<Result<UUID, String>> postUpdate(Letter announcement, Limits limits);
  }

  CompletableFuture<List<Letter>> inbox(UUID recipient);

  CompletableFuture<Optional<Letter>> find(UUID recipient, UUID letter);

  CompletableFuture<Optional<Letter>> read(UUID recipient, UUID letter, Instant at);

  CompletableFuture<Boolean> delete(UUID recipient, UUID letter);
}
