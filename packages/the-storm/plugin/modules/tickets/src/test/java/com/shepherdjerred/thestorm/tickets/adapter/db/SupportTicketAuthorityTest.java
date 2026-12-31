package com.shepherdjerred.thestorm.tickets.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.LegacyTicket;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class SupportTicketAuthorityTest {
  @TempDir Path directory;

  @Test
  void writerAuthorityRequiresReviewedLinksAndTheActiveFence() throws Exception {
    try (var database = StormDatabase.open(directory.resolve("t.db"))) {
      database.migrate("tickets", getClass().getClassLoader());
      var store = new JooqTicketStore(database, "test");
      var ticket =
          store
              .insert(
                  new TicketDraft(
                      UUID.fromString("00000000-0000-0000-0000-00000000000a"),
                      TicketCategory.GRIEF,
                      "synthetic report",
                      Optional.empty()),
                  Instant.parse("2020-01-01T00:00:00Z"))
              .get(5, java.util.concurrent.TimeUnit.SECONDS);
      var first = LegacyTicket.from(ticket);
      var digest = "c".repeat(64);
      var receipt = directory.resolve("authority-receipt.json");
      var run = "fe9ac310-fef5-4fbc-8777-6ad3027518be";
      var receiptJson =
          """
          {"exportFenceRun":"%s","result":{"data":{"environment":"beta","server":"test","digest":"%s",
           "ticketCount":1,"replayed":false,"links":[{"legacyNumber":%d,"createdMillis":%d,"submissionId":"%s","caseId":"SUP-91"}]}}}
          """
              .formatted(run, digest, first.number(), first.createdMillis(), first.submissionId());
      Files.writeString(receipt, receiptJson);
      var file = directory.resolve("t.db").toString();
      var arguments =
          new String[] {"authorize", "beta", "test", digest, receipt.toString(), file, run};
      assertThat(SupportTicketAuthority.writer(database, "test").join()).isEmpty();
      Files.writeString(receipt, receiptJson.replace(run, "8fbfdf86-f0ff-495b-97c7-6b3a45f939a7"));
      assertThatThrownBy(() -> SupportTicketReconcile.run(arguments))
          .hasMessage("Support import receipt belongs to a different export fence");
      Files.writeString(receipt, receiptJson);
      assertThatThrownBy(() -> SupportTicketReconcile.run(arguments))
          .hasRootCauseMessage("Support authority requires the exact active export fence");
      SupportTicketFence.run(new String[] {"freeze", "test", file, run});
      assertThatThrownBy(() -> SupportTicketReconcile.run(arguments))
          .hasRootCauseMessage("Apply the reviewed Support links before declaring authority");
      var apply = java.util.Arrays.copyOf(arguments, 6);
      apply[0] = "apply";
      assertThat(SupportTicketReconcile.run(apply))
          .isEqualTo("apply matched 1 Support links for test");
      assertThat(SupportTicketReconcile.run(arguments))
          .isEqualTo("Support authority recorded for beta/test");
      assertThat(SupportTicketAuthority.writer(database, "test").join().orElseThrow().environment())
          .isEqualTo("beta");
      assertThat(SupportTicketAuthority.writer(database, "other").join()).isEmpty();
      assertThat(SupportTicketReconcile.run(arguments))
          .isEqualTo("Support authority recorded for beta/test");
      var differentDigest = "d".repeat(64);
      Files.writeString(receipt, receiptJson.replace(digest, differentDigest));
      arguments[3] = differentDigest;
      assertThatThrownBy(() -> SupportTicketReconcile.run(arguments))
          .hasRootCauseMessage("Support authority belongs to another reviewed receipt");
      assertThatThrownBy(() -> SupportTicketFence.run(new String[] {"thaw", "test", file, run}))
          .hasStackTraceContaining("Support is authoritative for this ticket server");
      assertThat(SupportTicketFence.run(new String[] {"status", "test", file}))
          .isEqualTo("frozen test %s", run);
    }
  }
}
