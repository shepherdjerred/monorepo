package com.shepherdjerred.thestorm.mail.adapter.db;

import static com.shepherdjerred.thestorm.mail.adapter.db.generated.Tables.MAIL_ITEM_RESTORATION_AUDIT;
import static java.util.UUID.randomUUID;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.mail.adapter.db.generated.tables.records.MailItemRestorationAuditRecord;
import com.shepherdjerred.thestorm.mail.app.ItemRestorations;
import com.shepherdjerred.thestorm.mail.app.ItemRestorations.Status;
import com.shepherdjerred.thestorm.mail.app.Mail;
import com.shepherdjerred.thestorm.mail.app.MailItem;
import com.shepherdjerred.thestorm.mail.app.MailNotices;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqItemRestorationsTest {
  private static final ItemRestorations.Ticket TICKET =
      new ItemRestorations.Ticket("case-42", "Damaged sword");
  private static final Instant ISSUED = Instant.parse("2026-12-10T12:00:00Z");
  private static final MailItem SWORD = new MailItem(new byte[] {1, 2, 3});
  private static final String SUMMARY = "minecraft:diamond_sword";

  @TempDir Path directory;
  private final UUID recipient = randomUUID();
  private StormDatabase database;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("mail.db"));
    database.migrate("mail", getClass().getClassLoader());
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void sameKeyQueuesExactlyOnceEvenWhenSubmittedConcurrently() throws Exception {
    var restorations = new JooqItemRestorations(database, new MailNotices());
    var original = request(recipient, TICKET, SWORD);
    var first = restorations.queue(original);
    var retry = restorations.queue(request(recipient, TICKET, SWORD));
    assertThat(await(first)).isEqualTo(Result.ok(Status.QUEUED));
    assertThat(await(retry)).isEqualTo(Result.ok(Status.ALREADY_QUEUED));
    var mail = new JooqMail(database);
    assertThat(await(mail.list(recipient)))
        .extracting(Mail.Summary::id)
        .containsExactly(original.messageId());
    var audit = audit();
    assertThat(audit.getIssuerId()).isEqualTo(original.issuance().staffId().toString());
    assertThat(audit.getRecipientId()).isEqualTo(recipient.toString());
    assertThat(audit.getItemSummary()).isEqualTo(SUMMARY);
    assertThat(audit.getReason()).isEqualTo(TICKET.reason());
    assertThat(audit.getIdempotencyKey()).isEqualTo(TICKET.key());
    assertThat(audit.getIssuedAt()).isEqualTo(ISSUED.toString());
    assertThat(audit.getClaimed()).isFalse();
  }

  @Test
  void rejectsChangedPayloadsUnderTheSameKey() throws Exception {
    var restorations = new JooqItemRestorations(database, new MailNotices());
    await(restorations.queue(request(recipient, TICKET, SWORD)));
    var changed =
        List.of(
            request(randomUUID(), TICKET, SWORD),
            request(
                recipient, new ItemRestorations.Ticket(TICKET.key(), "Different reason"), SWORD),
            request(recipient, TICKET, new MailItem(new byte[] {9})));
    for (var retry : changed) {
      assertThat(await(restorations.queue(retry)).isOk()).isFalse();
    }
    assertThat(await(new JooqMail(database).list(recipient))).hasSize(1);
  }

  @Test
  void recordedClaimUsesTheDurableRewardReceiptAfterRestart() throws Exception {
    var original = request(recipient, TICKET, SWORD);
    await(new JooqItemRestorations(database, new MailNotices()).queue(original));
    close();
    open();

    var mail = new JooqMail(database);
    var token = randomUUID();
    var claim = new Mail.Claim(original.messageId(), recipient, "replacement", 1, token);
    assertThat(await(mail.reserve(claim)))
        .isEqualTo(
            Result.ok(new Mail.Batch(token, original.messageId(), recipient, List.of(SWORD))));
    assertThat(audit().getClaimed()).isFalse();
    await(mail.acknowledge(recipient, token));
    assertThat(audit().getClaimed()).isTrue();
    var restorations = new JooqItemRestorations(database, new MailNotices());
    assertThat(await(restorations.queue(request(recipient, TICKET, SWORD))))
        .isEqualTo(Result.ok(Status.ALREADY_CLAIMED));
    assertThat(await(mail.list(recipient))).isEmpty();
  }

  @Test
  void upgradesDeployedMailSchemaWithoutChangingExistingRewards() throws Exception {
    var oldResources = directory.resolve("deployed");
    var migrations = Files.createDirectories(oldResources.resolve("db/migration/mail"));
    var loader = getClass().getClassLoader();
    for (var file : List.of("V1__mail.sql", "V2__letters.sql")) {
      try (var input =
          Objects.requireNonNull(loader.getResourceAsStream("db/migration/mail/" + file))) {
        Files.copy(input, migrations.resolve(file));
      }
    }
    var oldFile = directory.resolve("deployed.db");
    var legacy =
        new Mail.Message(
            randomUUID(), recipient, "Existing reward", Map.of("reward", List.of(SWORD)));
    try (var legacyLoader = new URLClassLoader(new URL[] {oldResources.toUri().toURL()}, null);
        var deployed = StormDatabase.open(oldFile)) {
      deployed.migrate("mail", legacyLoader);
      await(new JooqMail(deployed).postOnce(legacy));
    }
    try (var upgraded = StormDatabase.open(oldFile)) {
      upgraded.migrate("mail", loader);
      var restorations = new JooqItemRestorations(upgraded, new MailNotices());
      var replacement = request(recipient, TICKET, SWORD);
      assertThat(await(restorations.queue(replacement))).isEqualTo(Result.ok(Status.QUEUED));
      assertThat(await(new JooqMail(upgraded).list(recipient)))
          .extracting(Mail.Summary::id)
          .containsExactlyInAnyOrder(legacy.id(), replacement.messageId());
    }
  }

  private MailItemRestorationAuditRecord audit() throws Exception {
    return await(database.read(dsl -> dsl.selectFrom(MAIL_ITEM_RESTORATION_AUDIT).fetchSingle()));
  }

  private static ItemRestorations.Request request(
      UUID recipient, ItemRestorations.Ticket ticket, MailItem item) {
    return new ItemRestorations.Request(
        randomUUID(),
        recipient,
        new ItemRestorations.Issuance(randomUUID(), ticket, ISSUED),
        new ItemRestorations.Replacement(item, SUMMARY));
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(10, TimeUnit.SECONDS);
  }
}
