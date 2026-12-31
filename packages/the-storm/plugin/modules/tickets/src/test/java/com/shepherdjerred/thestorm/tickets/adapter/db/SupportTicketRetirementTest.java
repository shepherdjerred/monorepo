package com.shepherdjerred.thestorm.tickets.adapter.db;

import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET_TRIAGE_DUPLICATE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.LegacyTicket;
import com.shepherdjerred.thestorm.tickets.domain.CommentDraft;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import com.shepherdjerred.thestorm.tickets.domain.TicketPriority;
import com.shepherdjerred.thestorm.tickets.domain.Triage;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class SupportTicketRetirementTest {
  private static final String RUN = "fe9ac310-fef5-4fbc-8777-6ad3027518be";
  private static final String DIGEST = "c".repeat(64);
  private static final Instant NOW = Instant.parse("2020-01-01T00:00:00Z");
  private static final UUID REPORTER = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  private static final UUID AUTHOR = UUID.fromString("00000000-0000-0000-0000-00000000000b");

  @TempDir Path directory;

  @Test
  void retiresOnlyReviewedContentAndKeepsLinksAndAuthority() throws Exception {
    var file = directory.resolve("tickets.db");
    var receipt = directory.resolve("receipt.json");
    try (var database = StormDatabase.open(file)) {
      database.migrate("tickets", getClass().getClassLoader());
      var store = new JooqTicketStore(database, "test");
      var other = new JooqTicketStore(database, "other");
      var draft =
          new TicketDraft(REPORTER, TicketCategory.GRIEF, "synthetic report", Optional.empty());
      var ticket = store.insert(draft, NOW).join();
      var otherTicket = other.insert(draft, NOW).join();
      var note = new CommentDraft(AUTHOR, true, "synthetic staff note");
      store.addComment(ticket.id(), note, NOW).join();
      var otherComment = other.addComment(otherTicket.id(), note, NOW).join();
      var triage = new Triage(TicketPriority.NORMAL, List.of(), "synthetic evidence", "draft", NOW);
      store.saveTriage(ticket.id(), triage).join();
      var legacy = LegacyTicket.from(ticket);
      var receiptJson = writeReceipt(receipt, legacy);

      SupportTicketFence.run(new String[] {"freeze", "test", file.toString(), RUN});
      assertThatThrownBy(() -> run("retire", file, receipt, DIGEST))
          .hasRootCauseMessage("Support authority requires the active export fence");
      SupportTicketReconcile.run(
          new String[] {"apply", "beta", "test", DIGEST, receipt.toString(), file.toString()});
      run("authorize", file, receipt, DIGEST);

      var wrongDigest = "d".repeat(64);
      Files.writeString(receipt, receiptJson.replace(DIGEST, wrongDigest));
      assertThatThrownBy(() -> run("retire", file, receipt, wrongDigest))
          .hasRootCauseMessage("Support authority belongs to another reviewed receipt");
      Files.writeString(receipt, receiptJson);
      assertThat(run("preview-retire", file, receipt, DIGEST))
          .isEqualTo("preview-retire matched 1 legacy tickets for beta/test");
      assertThat(store.find(ticket.id()).join()).isPresent();

      var reference = TICKET_TRIAGE_DUPLICATE;
      database
          .write(dsl ->
              dsl.insertInto(reference)
                  .set(reference.TICKET_ID, Math.toIntExact(otherTicket.id()))
                  .set(reference.DUPLICATE_ID, Math.toIntExact(ticket.id()))
                  .execute())
          .join();
      assertThatThrownBy(() -> run("retire", file, receipt, DIGEST))
          .hasRootCauseMessage("Another server has a triage reference to a retained ticket");
      assertThat(store.find(ticket.id()).join()).isPresent();
      database
          .write(dsl ->
              dsl.deleteFrom(reference)
                  .where(reference.TICKET_ID.eq(Math.toIntExact(otherTicket.id())))
                  .execute())
          .join();

      assertThat(run("retire", file, receipt, DIGEST))
          .isEqualTo("retired 1 legacy tickets for beta/test");
      assertThat(run("retire", file, receipt, DIGEST))
          .isEqualTo("retired 0 legacy tickets for beta/test");
      assertThat(store.find(ticket.id()).join()).isEmpty();
      assertThat(other.find(otherTicket.id()).join()).contains(otherTicket);
      assertThat(other.comments(otherTicket.id()).join()).containsExactly(otherComment);
      assertThat(
              new JooqSupportTicketLinks(database).find(legacy).join().orElseThrow().id().value())
          .isEqualTo("SUP-91");
      assertThat(SupportTicketAuthority.writer(database, "test").join()).isPresent();
    }
  }

  private static String writeReceipt(Path receipt, LegacyTicket legacy) throws Exception {
    var json =
        """
        {"exportFenceRun":"%s","result":{"data":{"environment":"beta","server":"test","digest":"%s",
         "ticketCount":1,"replayed":false,"links":[{"legacyNumber":%d,"createdMillis":%d,"submissionId":"%s","caseId":"SUP-91"}]}}}
        """
            .formatted(RUN, DIGEST, legacy.number(), legacy.createdMillis(), legacy.submissionId());
    Files.writeString(receipt, json);
    return json;
  }

  private static String run(String action, Path file, Path receipt, String digest)
      throws Exception {
    return SupportTicketReconcile.run(
        new String[] {action, "beta", "test", digest, receipt.toString(), file.toString(), RUN});
  }
}
