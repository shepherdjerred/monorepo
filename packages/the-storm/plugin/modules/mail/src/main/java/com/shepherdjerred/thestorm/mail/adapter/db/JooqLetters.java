package com.shepherdjerred.thestorm.mail.adapter.db;

import static com.shepherdjerred.thestorm.mail.adapter.db.generated.Tables.MAIL_LETTERS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.mail.adapter.db.generated.tables.records.MailLettersRecord;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.mail.app.MailNotices;
import com.shepherdjerred.thestorm.mail.domain.MailCopy;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** Capacity and sender throttle checks share the insertion's writer transaction. */
public final class JooqLetters implements Letters, Letters.UpdatePosts {
  private final StormDatabase database;
  private final MailNotices notices;

  private record WriteOutcome(Result<UUID, String> result, boolean inserted) {}

  public JooqLetters(StormDatabase database) {
    this(database, new MailNotices());
  }

  public JooqLetters(StormDatabase database, MailNotices notices) {
    this.database = database;
    this.notices = notices;
  }

  @Override
  public CompletableFuture<Result<UUID, String>> send(Letter letter, Limits limits) {
    return deliver(letter, limits, List.of());
  }

  @Override
  public CompletableFuture<Result<UUID, String>> post(Letter letter, Limits limits) {
    return post(letter, limits, List.of(letter.id().toString()));
  }

  @Override
  public CompletableFuture<Result<UUID, String>> postUpdate(Letter announcement, Limits limits) {
    var key = "storm-update-mail/" + announcement.id() + "/" + announcement.recipient();
    var id = UUID.nameUUIDFromBytes(key.getBytes(StandardCharsets.UTF_8));
    var letter =
        new Letter(
            id,
            announcement.sender(),
            announcement.senderName(),
            announcement.recipient(),
            announcement.text(),
            announcement.sentAt(),
            announcement.read());
    // Old deliveries used the announcement ID itself. Keep that receipt for its owner.
    return post(letter, limits, List.of(id.toString(), announcement.id().toString()));
  }

  private CompletableFuture<Result<UUID, String>> post(
      Letter letter, Limits limits, List<String> receiptIds) {
    if (!letter.sender().equals(SERVER))
      throw new IllegalArgumentException("only the server posts letters: " + letter.sender());
    return deliver(letter, limits, receiptIds);
  }

  private CompletableFuture<Result<UUID, String>> deliver(
      Letter letter, Limits limits, List<String> receiptIds) {
    if (invalidText(letter, limits))
      return CompletableFuture.completedFuture(Result.err(MailCopy.letterInvalidLength()));
    if (letter.sender().equals(letter.recipient()))
      return CompletableFuture.completedFuture(Result.err(MailCopy.letterSelfDenied()));
    return database
        .write(dsl -> writeLetter(dsl, letter, limits, receiptIds))
        .thenApply(outcome -> {
          if (outcome.inserted()) notices.delivered(letter.recipient());
          return outcome.result();
        });
  }

  private static WriteOutcome writeLetter(
      DSLContext dsl, Letter letter, Limits limits, List<String> receiptIds) {
    if (receiptIds.isEmpty()) {
      var tooSoon = intervalError(dsl, letter, limits);
      if (tooSoon.isPresent()) {
        return new WriteOutcome(Result.err(tooSoon.orElseThrow()), false);
      }
    } else {
      var receipt =
          dsl.select(MAIL_LETTERS.ID)
              .from(MAIL_LETTERS)
              .where(MAIL_LETTERS.ID.in(receiptIds))
              .and(MAIL_LETTERS.SENDER.eq(SERVER.toString()))
              .and(MAIL_LETTERS.RECIPIENT.eq(letter.recipient().toString()))
              .fetchOne(MAIL_LETTERS.ID);
      if (receipt != null) return new WriteOutcome(Result.ok(UUID.fromString(receipt)), false);
    }
    if (full(dsl, letter.recipient(), limits)) {
      return new WriteOutcome(Result.err(MailCopy.letterInboxFull()), false);
    }
    insert(dsl, letter);
    return new WriteOutcome(Result.ok(letter.id()), true);
  }

  @Override
  public CompletableFuture<Result<Delivery, String>> sendMany(List<Letter> letters, Limits limits) {
    var first = letters.getFirst();
    if (letters.stream()
        .anyMatch(letter ->
            !letter.sender().equals(first.sender())
                || letter.sender().equals(letter.recipient())
                || !letter.text().equals(first.text())))
      throw new IllegalArgumentException("a batch is one text from one sender to other players");
    if (letters.stream().map(Letter::recipient).distinct().count() != letters.size())
      throw new IllegalArgumentException("a batch has one letter per recipient");
    if (invalidText(first, limits))
      return CompletableFuture.completedFuture(Result.err(MailCopy.letterInvalidLength()));
    return database
        .<Result<Delivery, String>>write(dsl -> {
          var tooSoon = intervalError(dsl, first, limits);
          if (tooSoon.isPresent()) return Result.err(tooSoon.orElseThrow());
          var delivered = new ArrayList<UUID>();
          var mailboxFull = new ArrayList<UUID>();
          for (var letter : letters) {
            if (full(dsl, letter.recipient(), limits)) {
              mailboxFull.add(letter.recipient());
            } else {
              insert(dsl, letter);
              delivered.add(letter.recipient());
            }
          }
          return Result.ok(new Delivery(delivered, mailboxFull));
        })
        .thenApply(result -> {
          if (result instanceof Result.Ok<Delivery, String>(var delivery)) {
            delivery.delivered().forEach(notices::delivered);
          }
          return result;
        });
  }

  private static boolean invalidText(Letter letter, Limits limits) {
    var text = letter.text();
    return text.isBlank() || text.codePointCount(0, text.length()) > limits.maxLength();
  }

  /** The refusal when the sender wrote within the interval; empty when they may send. */
  private static Optional<String> intervalError(DSLContext dsl, Letter letter, Limits limits) {
    var last =
        dsl.select(MAIL_LETTERS.SENT_AT)
            .from(MAIL_LETTERS)
            .where(MAIL_LETTERS.SENDER.eq(letter.sender().toString()))
            .orderBy(MAIL_LETTERS.SENT_AT.desc())
            .limit(1)
            .fetchOne(MAIL_LETTERS.SENT_AT);
    return last != null
            && letter
                .sentAt()
                .isBefore(Instant.ofEpochMilli(last).plusSeconds(limits.intervalSeconds()))
        ? Optional.of(MailCopy.letterRateLimited(limits.intervalSeconds()))
        : Optional.empty();
  }

  private static boolean full(DSLContext dsl, UUID recipient, Limits limits) {
    return dsl.fetchCount(
            MAIL_LETTERS,
            MAIL_LETTERS.RECIPIENT.eq(recipient.toString()).and(MAIL_LETTERS.DELETED.eq(0)))
        >= limits.inboxLimit();
  }

  private static void insert(DSLContext dsl, Letter letter) {
    dsl.insertInto(MAIL_LETTERS)
        .set(MAIL_LETTERS.ID, letter.id().toString())
        .set(MAIL_LETTERS.SENDER, letter.sender().toString())
        .set(MAIL_LETTERS.SENDER_NAME, letter.senderName())
        .set(MAIL_LETTERS.RECIPIENT, letter.recipient().toString())
        .set(MAIL_LETTERS.TEXT, letter.text())
        .set(MAIL_LETTERS.SENT_AT, letter.sentAt().toEpochMilli())
        .set(MAIL_LETTERS.DELETED, 0)
        .execute();
  }

  @Override
  public CompletableFuture<List<Letter>> inbox(UUID recipient) {
    return database.read(dsl ->
        dsl.selectFrom(MAIL_LETTERS)
            .where(MAIL_LETTERS.RECIPIENT.eq(recipient.toString()))
            .and(MAIL_LETTERS.DELETED.eq(0))
            .orderBy(MAIL_LETTERS.SENT_AT.desc())
            .fetch()
            .map(JooqLetters::letter));
  }

  @Override
  public CompletableFuture<Optional<Letter>> find(UUID recipient, UUID id) {
    return database.read(dsl ->
        Optional.ofNullable(
                dsl.selectFrom(MAIL_LETTERS)
                    .where(MAIL_LETTERS.ID.eq(id.toString()))
                    .and(MAIL_LETTERS.RECIPIENT.eq(recipient.toString()))
                    .and(MAIL_LETTERS.DELETED.eq(0))
                    .fetchOne())
            .map(JooqLetters::letter));
  }

  @Override
  public CompletableFuture<Optional<Letter>> read(UUID recipient, UUID id, Instant at) {
    return database.write(dsl -> {
      var row =
          dsl.selectFrom(MAIL_LETTERS)
              .where(MAIL_LETTERS.ID.eq(id.toString()))
              .and(MAIL_LETTERS.RECIPIENT.eq(recipient.toString()))
              .and(MAIL_LETTERS.DELETED.eq(0))
              .fetchOne();
      if (row == null) return Optional.empty();
      if (row.getReadAt() == null)
        dsl.update(MAIL_LETTERS)
            .set(MAIL_LETTERS.READ_AT, at.toEpochMilli())
            .where(MAIL_LETTERS.ID.eq(id.toString()))
            .execute();
      return Optional.of(letter(row));
    });
  }

  @Override
  public CompletableFuture<Boolean> delete(UUID recipient, UUID id) {
    return database.write(dsl ->
        dsl.update(MAIL_LETTERS)
                .set(MAIL_LETTERS.DELETED, 1)
                .where(MAIL_LETTERS.ID.eq(id.toString()))
                .and(MAIL_LETTERS.RECIPIENT.eq(recipient.toString()))
                .and(MAIL_LETTERS.DELETED.eq(0))
                .execute()
            == 1);
  }

  private static Letter letter(MailLettersRecord row) {
    return new Letter(
        UUID.fromString(row.getId()),
        UUID.fromString(row.getSender()),
        row.getSenderName(),
        UUID.fromString(row.getRecipient()),
        row.getText(),
        Instant.ofEpochMilli(row.getSentAt()),
        row.getReadAt() != null);
  }
}
