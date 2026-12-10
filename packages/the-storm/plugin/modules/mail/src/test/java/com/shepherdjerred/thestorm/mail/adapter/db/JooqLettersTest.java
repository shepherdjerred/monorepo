package com.shepherdjerred.thestorm.mail.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.mail.app.MailNotices;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Transactional limits, recipient-only access, Unicode and restart durability. */
final class JooqLettersTest {
  @TempDir Path directory;
  private static final Instant NOW = Instant.parse("2026-10-04T12:00:00Z");
  private static final Letters.Limits LIMITS = new Letters.Limits(2000, 10, 1);

  private Letters.Letter letter(UUID sender, UUID recipient, Instant time, String text) {
    return new Letters.Letter(UUID.randomUUID(), sender, "Sender", recipient, text, time, false);
  }

  @Test
  void concurrentSendersCannotOverflowAndSenderCannotReadOrDelete() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var letters = new JooqLetters(db);
      var owner = UUID.randomUUID();
      var first = letter(UUID.randomUUID(), owner, NOW, "First");
      var second = letter(UUID.randomUUID(), owner, NOW, "Second");
      var sendFirst = letters.send(first, LIMITS);
      var sendSecond = letters.send(second, LIMITS);
      assertThat(List.of(await(sendFirst).isOk(), await(sendSecond).isOk()))
          .containsExactly(true, false);
      assertThat(await(letters.inbox(owner))).containsExactly(first);
      assertThat(await(letters.read(first.sender(), first.id(), NOW))).isEmpty();
      assertThat(await(letters.delete(first.sender(), first.id()))).isFalse();
      assertThat(await(letters.read(owner, first.id(), NOW))).isPresent();
      assertThat(await(letters.inbox(owner)).getFirst().read()).isTrue();
    }
  }

  @Test
  void deletionFreesCapacityButDoesNotResetSenderThrottle() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var letters = new JooqLetters(db);
      var sender = UUID.randomUUID();
      var owner = UUID.randomUUID();
      var first = letter(sender, owner, NOW, "Hello");
      assertThat(await(letters.send(first, LIMITS)).isOk()).isTrue();
      assertThat(await(letters.delete(owner, first.id()))).isTrue();
      assertThat(
              await(letters.send(letter(sender, owner, NOW.plusSeconds(9), "Again"), LIMITS))
                  .isOk())
          .isFalse();
      assertThat(
              await(letters.send(letter(sender, owner, NOW.plusSeconds(10), "Again"), LIMITS))
                  .isOk())
          .isTrue();
    }
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      int count =
          await(
              db.read(sql ->
                  sql.fetchCount(
                      com.shepherdjerred.thestorm.mail.adapter.db.generated.Tables.MAIL_LETTERS)));
      assertThat(count).isEqualTo(2);
    }
  }

  @Test
  void lengthUsesCodePointsAndSelfMailIsRefused() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var letters = new JooqLetters(db);
      var sender = UUID.randomUUID();
      var owner = UUID.randomUUID();
      assertThat(await(letters.send(letter(sender, sender, NOW, "Self"), LIMITS)).isOk()).isFalse();
      assertThat(await(letters.send(letter(sender, owner, NOW, "😀".repeat(2001)), LIMITS)).isOk())
          .isFalse();
      assertThat(await(letters.send(letter(sender, owner, NOW, "😀".repeat(2000)), LIMITS)).isOk())
          .isTrue();
    }
  }

  private List<Letters.Letter> batch(UUID sender, Instant time, String text, UUID... recipients) {
    return java.util.Arrays.stream(recipients)
        .map(recipient -> letter(sender, recipient, time, text))
        .toList();
  }

  @Test
  void aBatchSpendsTheSendIntervalOnceAndWritesOneLetterPerRecipient() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var letters = new JooqLetters(db);
      var sender = UUID.randomUUID();
      var first = UUID.randomUUID();
      var second = UUID.randomUUID();
      var third = UUID.randomUUID();

      var sent =
          await(letters.sendMany(batch(sender, NOW, "Hi all", first, second, third), LIMITS));

      assertThat(sent.isOk()).isTrue();
      var delivery = delivery(sent);
      assertThat(delivery.delivered()).containsExactly(first, second, third);
      assertThat(delivery.mailboxFull()).isEmpty();
      assertThat(await(letters.inbox(second)))
          .extracting(Letters.Letter::text)
          .containsExactly("Hi all");
      // The whole batch was one letter as far as the throttle goes, so the next one waits.
      var tooSoon =
          await(letters.sendMany(batch(sender, NOW.plusSeconds(9), "Again", first), LIMITS));
      assertThat(tooSoon.isOk()).isFalse();
      assertThat(await(letters.inbox(first))).hasSize(1);
      var later = UUID.randomUUID();
      assertThat(
              delivery(
                      await(
                          letters.sendMany(
                              batch(sender, NOW.plusSeconds(10), "Later", later), LIMITS)))
                  .delivered())
          .containsExactly(later);
    }
  }

  @Test
  void aBatchSkipsFullMailboxesAndStillWritesTheRest() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var notices = new MailNotices();
      var letters = new JooqLetters(db, notices);
      var sender = UUID.randomUUID();
      var full = UUID.randomUUID();
      var roomy = UUID.randomUUID();
      assertThat(
              await(letters.send(letter(UUID.randomUUID(), full, NOW, "Already here"), LIMITS))
                  .isOk())
          .isTrue();

      var notified = new ArrayList<UUID>();
      var _ = notices.subscribe(notified::add);
      var sent = await(letters.sendMany(batch(sender, NOW, "Hello", full, roomy), LIMITS));

      var delivery = delivery(sent);
      assertThat(delivery.delivered()).containsExactly(roomy);
      assertThat(delivery.mailboxFull()).containsExactly(full);
      assertThat(notified).containsExactly(roomy);
      assertThat(await(letters.inbox(full)))
          .extracting(Letters.Letter::text)
          .containsExactly("Already here");
      assertThat(await(letters.inbox(roomy)))
          .extracting(Letters.Letter::text)
          .containsExactly("Hello");
    }
  }

  @Test
  void aBatchWithEveryMailboxFullIsStillAnOutcomeNotAnError() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var letters = new JooqLetters(db);
      var full = UUID.randomUUID();
      assertThat(
              await(letters.send(letter(UUID.randomUUID(), full, NOW, "Already here"), LIMITS))
                  .isOk())
          .isTrue();

      var sent = await(letters.sendMany(batch(UUID.randomUUID(), NOW, "Hello", full), LIMITS));

      var delivery = delivery(sent);
      assertThat(delivery.delivered()).isEmpty();
      assertThat(delivery.mailboxFull()).containsExactly(full);
    }
  }

  @Test
  void aBatchRefusesBlankAndOverlongTextWithoutWritingAnything() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var letters = new JooqLetters(db);
      var sender = UUID.randomUUID();
      var recipient = UUID.randomUUID();

      assertThat(await(letters.sendMany(batch(sender, NOW, "  ", recipient), LIMITS)).isOk())
          .isFalse();
      assertThat(
              await(letters.sendMany(batch(sender, NOW, "😀".repeat(2001), recipient), LIMITS))
                  .isOk())
          .isFalse();
      assertThat(await(letters.inbox(recipient))).isEmpty();
    }
  }

  @Test
  void aBatchMustBeOneTextFromOneSenderWithOneLetterPerOtherRecipient() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var letters = new JooqLetters(db);
      var sender = UUID.randomUUID();
      var recipient = UUID.randomUUID();

      assertThatThrownBy(() -> letters.sendMany(batch(sender, NOW, "Hi", sender), LIMITS))
          .isInstanceOf(IllegalArgumentException.class);
      assertThatThrownBy(
              () -> letters.sendMany(batch(sender, NOW, "Hi", recipient, recipient), LIMITS))
          .isInstanceOf(IllegalArgumentException.class);
    }
  }

  private static Letters.Delivery delivery(Result<Letters.Delivery, String> result) {
    return switch (result) {
      case Result.Ok<Letters.Delivery, String>(var delivery) -> delivery;
      case Result.Err<Letters.Delivery, String>(var error) ->
          throw new AssertionError("expected a delivery but got: " + error);
    };
  }

  @Test
  void theServerPostsWithoutTheSenderIntervalButWithinTheMailboxAndLengthLimits() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var letters = new JooqLetters(db);
      var first = UUID.randomUUID();
      var second = UUID.randomUUID();
      assertThat(await(letters.post(letter(Letters.SERVER, first, NOW, "Welcome"), LIMITS)).isOk())
          .isTrue();
      // The same second, to another player: no interval for the server.
      assertThat(await(letters.post(letter(Letters.SERVER, second, NOW, "Welcome"), LIMITS)).isOk())
          .isTrue();
      // LIMITS allows one letter per mailbox; a posted letter still respects it.
      assertThat(await(letters.post(letter(Letters.SERVER, first, NOW, "Again"), LIMITS)))
          .isEqualTo(com.shepherdjerred.thestorm.core.result.Result.err("That mailbox is full."));
      assertThat(
              await(
                      letters.post(
                          letter(Letters.SERVER, UUID.randomUUID(), NOW, "x".repeat(2001)), LIMITS))
                  .isOk())
          .isFalse();
      assertThat(await(letters.inbox(first)).getFirst().sender()).isEqualTo(Letters.SERVER);
      assertThatThrownBy(() -> letters.post(letter(first, second, NOW, "Forged"), LIMITS))
          .isInstanceOf(IllegalArgumentException.class);
    }
  }

  @Test
  void aServerPostRetryReusesItsReceiptEvenAfterDeletion() throws Exception {
    try (var db = StormDatabase.open(directory.resolve("mail.db"))) {
      db.migrate("mail", getClass().getClassLoader());
      var letters = new JooqLetters(db);
      var owner = UUID.randomUUID();
      var welcome = letter(Letters.SERVER, owner, NOW, "Welcome");
      var receipt = await(letters.post(welcome, LIMITS));

      assertThat(receipt.isOk()).isTrue();
      assertThat(await(letters.post(welcome, LIMITS))).isEqualTo(receipt);
      assertThat(await(letters.inbox(owner))).containsExactly(welcome);
      assertThat(await(letters.delete(owner, welcome.id()))).isTrue();
      assertThat(await(letters.post(welcome, LIMITS))).isEqualTo(receipt);
      assertThat(await(letters.inbox(owner))).isEmpty();

      await(new JooqPlayerReset(db).reset(owner));
      assertThat(await(letters.post(welcome, LIMITS))).isEqualTo(receipt);
      assertThat(await(letters.inbox(owner))).containsExactly(welcome);
    }
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(10, TimeUnit.SECONDS);
  }
}
