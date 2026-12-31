package com.shepherdjerred.thestorm.tickets.adapter.db;

import static com.shepherdjerred.thestorm.tickets.adapter.db.generated.Tables.TICKET;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportImportReceipt;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.LegacyTicket;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.Reconciliation;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks.StagedLink;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseId;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import com.shepherdjerred.thestorm.tickets.domain.CommentDraft;
import com.shepherdjerred.thestorm.tickets.domain.Ticket;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import com.shepherdjerred.thestorm.tickets.domain.TicketError;
import com.shepherdjerred.thestorm.tickets.domain.TicketFilter;
import com.shepherdjerred.thestorm.tickets.domain.TicketLocation;
import com.shepherdjerred.thestorm.tickets.domain.TicketPriority;
import com.shepherdjerred.thestorm.tickets.domain.TicketStatus;
import com.shepherdjerred.thestorm.tickets.domain.Triage;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqTicketStoreTest {

  private static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  private static final UUID BOB = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  private static final Instant NOW = Instant.parse("2017-06-01T12:00:00Z");

  @TempDir Path directory;

  private StormDatabase database;
  private JooqTicketStore store;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("tickets", JooqTicketStoreTest.class.getClassLoader());
    store = new JooqTicketStore(database, "test");
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void ticketsRoundTripWithLocation() throws Exception {
    var draft =
        new TicketDraft(
            ALICE,
            TicketCategory.GRIEF,
            "someone broke my wall",
            Optional.of(new TicketLocation("world", 10, 64, -30)));

    var inserted = store.insert(draft, NOW).get(5, TimeUnit.SECONDS);
    var found = store.find(inserted.id()).get(5, TimeUnit.SECONDS);

    assertThat(inserted.id()).isEqualTo(1);
    assertThat(found).contains(inserted);
    assertThat(found.orElseThrow().location()).contains(new TicketLocation("world", 10, 64, -30));
  }

  @Test
  void serversSeeOnlyTheirOwnTickets() throws Exception {
    var other = new JooqTicketStore(database, "other");
    var mine =
        store
            .insert(new TicketDraft(ALICE, TicketCategory.GRIEF, "grief", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var theirs =
        other
            .insert(new TicketDraft(ALICE, TicketCategory.GRIEF, "grief", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);

    assertThat(mine.server()).isEqualTo("test");
    assertThat(theirs.server()).isEqualTo("other");
    assertThat(store.find(theirs.id()).get(5, TimeUnit.SECONDS)).isEmpty();
    assertThat(store.list(TicketFilter.all()).get(5, TimeUnit.SECONDS)).containsExactly(mine);
    assertThat(other.list(TicketFilter.all()).get(5, TimeUnit.SECONDS)).containsExactly(theirs);
  }

  @Test
  void keepsStaffCommentsAndTriageWithinTheTicketServer() throws Exception {
    var other = new JooqTicketStore(database, "other");
    var ticket =
        other
            .insert(new TicketDraft(ALICE, TicketCategory.GRIEF, "grief", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var draft = new CommentDraft(BOB, true, "staff note");
    var comment = other.addComment(ticket.id(), draft, NOW).get(5, TimeUnit.SECONDS);
    var triage = new Triage(TicketPriority.NORMAL, List.of(), "staff evidence", "draft", NOW);

    assertThat(store.comments(ticket.id()).get(5, TimeUnit.SECONDS)).isEmpty();
    assertThatThrownBy(() -> store.addComment(ticket.id(), draft, NOW).get(5, TimeUnit.SECONDS))
        .isInstanceOf(ExecutionException.class)
        .hasRootCauseMessage("Ticket does not belong to this server");
    assertThatThrownBy(() -> store.saveTriage(ticket.id(), triage).get(5, TimeUnit.SECONDS))
        .isInstanceOf(ExecutionException.class)
        .hasRootCauseMessage("Ticket does not belong to this server");
    assertThat(other.comments(ticket.id()).get(5, TimeUnit.SECONDS)).containsExactly(comment);
    assertThat(other.find(ticket.id()).get(5, TimeUnit.SECONDS).orElseThrow().triage()).isEmpty();
  }

  @Test
  void freezesOnlyTheReviewedServerUntilTheSameRunThawsIt() throws Exception {
    var draft = new TicketDraft(ALICE, TicketCategory.GRIEF, "grief", Optional.empty());
    var ticket = store.insert(draft, NOW).get(5, TimeUnit.SECONDS);
    var staff = new CommentDraft(BOB, true, "staff note");
    var note = store.addComment(ticket.id(), staff, NOW).get(5, TimeUnit.SECONDS);
    var triage = new Triage(TicketPriority.NORMAL, List.of(), "staff evidence", "draft", NOW);
    store.saveTriage(ticket.id(), triage).get(5, TimeUnit.SECONDS);
    var file = directory.resolve("t.db").toString();
    var run = "845db3af-5b10-4295-a2e7-01dbf5ccffd8";
    var wrong = "7e5f16c5-d29e-4d03-b742-cdfcdac00bc0";
    assertThat(SupportTicketFence.run(new String[] {"status", "test", file}))
        .isEqualTo("open test");
    var freeze = new String[] {"freeze", "test", file, run};
    var frozen = "frozen test " + run;
    assertThat(SupportTicketFence.run(freeze)).isEqualTo(frozen);
    assertThat(SupportTicketFence.run(freeze)).isEqualTo(frozen);
    assertThat(SupportTicketFence.run(new String[] {"status", "test", file})).isEqualTo(frozen);
    assertThatThrownBy(() -> SupportTicketFence.run(new String[] {"thaw", "test", file, wrong}))
        .hasRootCauseMessage("Ticket export belongs to another run");

    assertFrozen(store.insert(draft, NOW));
    assertFrozen(store.save(ticket));
    assertFrozen(store.addComment(ticket.id(), staff, NOW));
    assertFrozen(store.saveTriage(ticket.id(), triage));
    assertFrozen(new JooqPlayerReset(database).reset(ALICE));
    assertThat(store.comments(ticket.id()).get(5, TimeUnit.SECONDS)).containsExactly(note);
    assertThat(store.find(ticket.id()).get(5, TimeUnit.SECONDS).orElseThrow().triage())
        .contains(triage);
    var alias = LegacyTicket.from(ticket);
    var receipt = new StagedLink(alias, alias.submissionId(), new CaseId("SUP-96"));
    var links = new JooqSupportTicketLinks(database);
    assertThat(
            links.reconcile(new Reconciliation("test", List.of(receipt))).get(5, TimeUnit.SECONDS))
        .hasSize(1);
    var other = new JooqTicketStore(database, "other");
    assertThat(other.insert(draft, NOW).get(5, TimeUnit.SECONDS).server()).isEqualTo("other");
    assertThat(SupportTicketFence.run(new String[] {"thaw", "test", file, run}))
        .isEqualTo("open test");
    assertThat(store.insert(draft, NOW).get(5, TimeUnit.SECONDS).server()).isEqualTo("test");
  }

  private static void assertFrozen(CompletableFuture<?> write) {
    assertThatThrownBy(() -> write.get(5, TimeUnit.SECONDS))
        .isInstanceOf(ExecutionException.class)
        .hasStackTraceContaining("Ticket history is frozen for Support export");
  }

  @Test
  void reservesTheSameMinecraftNumberOnRetryWhileHistoryIsFrozen() throws Exception {
    var draft = new TicketDraft(ALICE, TicketCategory.GRIEF, "grief", Optional.empty());
    var first = store.insert(draft, NOW).get(5, TimeUnit.SECONDS);
    var links = new JooqSupportTicketLinks(database);
    var file = directory.resolve("t.db").toString();
    var run = "845db3af-5b10-4295-a2e7-01dbf5ccffd8";
    var request = UUID.fromString("89a36489-44b9-4b7d-aecb-3b13f728bd42");
    SupportTicketFence.run(new String[] {"freeze", "test", file, run});

    var reserved = links.reserve("test", request, NOW.plusSeconds(1)).get(5, TimeUnit.SECONDS);
    assertThat(reserved.number()).isEqualTo(first.id() + 1);
    assertThat(links.reserve("test", request, NOW.plusSeconds(2)).get(5, TimeUnit.SECONDS))
        .isEqualTo(reserved);
    assertThat(store.list(TicketFilter.all()).get(5, TimeUnit.SECONDS)).containsExactly(first);
    var anotherServer = links.reserve("other", request, NOW).get(5, TimeUnit.SECONDS);
    assertThat(anotherServer.number()).isEqualTo(reserved.number() + 1);
    SupportTicketFence.run(new String[] {"thaw", "test", file, run});
    assertThat(store.insert(draft, NOW).get(5, TimeUnit.SECONDS).id())
        .isEqualTo(anotherServer.number() + 1);
  }

  @Test
  void erasureDoesNotReleaseTicketOrCommentNumbers() throws Exception {
    var first =
        store
            .insert(new TicketDraft(ALICE, TicketCategory.CHAT, "spam", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var firstComment =
        store
            .addComment(first.id(), new CommentDraft(ALICE, false, "more detail"), NOW)
            .get(5, TimeUnit.SECONDS);
    new JooqPlayerReset(database).reset(ALICE).get(5, TimeUnit.SECONDS);
    assertThat(store.list(TicketFilter.all()).get(5, TimeUnit.SECONDS)).isEmpty();

    var otherServer = new JooqTicketStore(database, "other");
    var second =
        otherServer
            .insert(new TicketDraft(BOB, TicketCategory.THEFT, "stolen", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var secondComment =
        otherServer
            .addComment(second.id(), new CommentDraft(BOB, false, "more detail"), NOW)
            .get(5, TimeUnit.SECONDS);

    assertThat(second.id()).isGreaterThan(first.id());
    assertThat(secondComment.id()).isGreaterThan(firstComment.id());
  }

  @Test
  void idsAreConsecutiveAcrossStoreInstances() throws Exception {
    var first =
        store
            .insert(new TicketDraft(ALICE, TicketCategory.CHAT, "spam", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var second =
        new JooqTicketStore(database, "test")
            .insert(new TicketDraft(BOB, TicketCategory.THEFT, "stolen", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);

    assertThat(first.id()).isEqualTo(1);
    assertThat(second.id()).isEqualTo(2);
  }

  @Test
  void supportLinksSurviveErasureWithoutMatchingAnotherServerOrIncarnation() throws Exception {
    var original =
        store
            .insert(new TicketDraft(ALICE, TicketCategory.CHAT, "spam", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var key = LegacyTicket.from(original);
    var links = new JooqSupportTicketLinks(database);
    var remote = new CaseId("SUP-61");
    var receipt = links.link(key, remote).get(5, TimeUnit.SECONDS);
    assertThat(links.link(key, remote).get(5, TimeUnit.SECONDS)).isEqualTo(receipt);
    assertThatThrownBy(() -> links.link(key, new CaseId("SUP-62")).get(5, TimeUnit.SECONDS))
        .isInstanceOf(ExecutionException.class)
        .hasRootCauseMessage("Legacy ticket already has a different Support case");

    new JooqPlayerReset(database).reset(ALICE).get(5, TimeUnit.SECONDS);
    var restarted = new JooqSupportTicketLinks(database);
    assertThat(restarted.find(key).get(5, TimeUnit.SECONDS)).contains(receipt);
    var reused = new LegacyTicket("test", key.number(), key.createdMillis() + 1);
    var other = new LegacyTicket("other", key.number(), key.createdMillis());
    assertThat(reused.submissionId()).isNotEqualTo(key.submissionId());
    assertThat(other.submissionId()).isNotEqualTo(key.submissionId());
    assertThat(restarted.find(reused).get(5, TimeUnit.SECONDS)).isEmpty();
    assertThat(restarted.find(other).get(5, TimeUnit.SECONDS)).isEmpty();
    assertThatThrownBy(() -> restarted.link(key, remote).get(5, TimeUnit.SECONDS))
        .isInstanceOf(ExecutionException.class)
        .hasRootCauseMessage("Legacy ticket changed before the Support link was saved");
  }

  @Test
  void reconciliationPreviewsAndCommitsOnlyTheSelectedServersTickets() throws Exception {
    var first = insertForLink(store, ALICE, "SUP-71");
    var second = insertForLink(store, BOB, "SUP-72");
    var other = insertForLink(new JooqTicketStore(database, "other"), BOB, "SUP-73");
    var links = new JooqSupportTicketLinks(database);
    var digest = "a".repeat(64);
    var config = new TicketConfig(10, "test");
    var response =
        """
        {"result":{"data":{
          "environment":"beta","server":"test","digest":"%s",
          "ticketCount":2,"replayed":false,"links":[%s,%s]
        }}}
        """
            .formatted(digest, receiptLink(first), receiptLink(second));
    var staged = SupportImportReceipt.read(response, Environment.BETA, config, digest);
    var receipt = directory.resolve("support receipt.json");
    Files.writeString(receipt, response);
    var databaseFile = directory.resolve("t.db");
    var arguments =
        new String[] {
          "preview", "beta", "test", digest, receipt.toString(), databaseFile.toString()
        };
    assertThat(staged.links()).containsExactly(first, second);
    store
        .addComment(first.ticket().number(), new CommentDraft(ALICE, false, "public"), NOW)
        .get(5, TimeUnit.SECONDS);
    store
        .addComment(first.ticket().number(), new CommentDraft(BOB, true, "staff"), NOW)
        .get(5, TimeUnit.SECONDS);

    assertThatThrownBy(() -> new Reconciliation("test", List.of(other)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("Staged Support link belongs to another server");
    assertThatThrownBy(
            () -> SupportImportReceipt.read(response, Environment.PRODUCTION, config, digest))
        .hasMessage("Support import receipt does not match the reviewed server snapshot");
    assertThatThrownBy(
            () -> SupportImportReceipt.read(response, Environment.BETA, config, "b".repeat(64)))
        .hasMessage("Support import receipt does not match the reviewed server snapshot");
    assertThatThrownBy(() ->
            SupportImportReceipt.read(
                response.replace("\"ticketCount\":2", "\"ticketCount\":3"),
                Environment.BETA,
                config,
                digest))
        .hasMessage("Support import receipt has incomplete ticket links");
    assertThatThrownBy(() -> new StagedLink(first.ticket(), other.submissionId(), first.caseId()))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("Support receipt has a different legacy identity");
    assertThatThrownBy(() ->
            links.preview(new Reconciliation("test", List.of(first))).get(5, TimeUnit.SECONDS))
        .hasRootCauseMessage("Staged Support links do not match the server's current tickets");

    var beforePreview = Files.readAllBytes(databaseFile);
    assertThat(SupportTicketReconcile.run(arguments))
        .isEqualTo("preview matched 2 Support links for test");
    assertThat(Files.readAllBytes(databaseFile)).containsExactly(beforePreview);
    var reviewed = links.preview(staged).get(5, TimeUnit.SECONDS);
    assertThat(links.find(first.ticket()).get(5, TimeUnit.SECONDS)).isEmpty();
    arguments[0] = "apply";
    assertThat(SupportTicketReconcile.run(arguments))
        .isEqualTo("apply matched 2 Support links for test");
    assertThat(links.find(first.ticket()).get(5, TimeUnit.SECONDS)).isPresent();
    var committed = links.reconcile(reviewed).get(5, TimeUnit.SECONDS);
    assertThat(committed)
        .extracting(thread -> thread.id())
        .containsExactly(first.caseId(), second.caseId());
    assertThat(links.reconcile(reviewed).get(5, TimeUnit.SECONDS)).isEqualTo(committed);
    assertThat(links.find(other.ticket()).get(5, TimeUnit.SECONDS)).isEmpty();
    assertThat(store.comments(first.ticket().number()).get(5, TimeUnit.SECONDS))
        .extracting(comment -> comment.staffOnly())
        .containsExactly(false, true);
  }

  private static String receiptLink(StagedLink link) {
    return """
    {"legacyNumber":%d,"createdMillis":%d,"submissionId":"%s","caseId":"%s"}
    """
        .formatted(
            link.ticket().number(),
            link.ticket().createdMillis(),
            link.submissionId(),
            link.caseId().value());
  }

  @Test
  void reconciliationRejectsAnyChangeToTheSourceIncarnationBeforeCommit() throws Exception {
    var first = insertForLink(store, ALICE, "SUP-81");
    var second = insertForLink(store, BOB, "SUP-82");
    var links = new JooqSupportTicketLinks(database);
    var reviewed =
        links.preview(new Reconciliation("test", List.of(first, second))).get(5, TimeUnit.SECONDS);
    database
        .write(dsl ->
            dsl.update(TICKET)
                .set(TICKET.CREATED_MS, second.ticket().createdMillis() + 1)
                .where(TICKET.ID.eq(second.ticket().number()))
                .execute())
        .get(5, TimeUnit.SECONDS);

    assertThatThrownBy(() -> links.reconcile(reviewed).get(5, TimeUnit.SECONDS))
        .hasRootCauseMessage("Staged Support links do not match the server's current tickets");
    assertThat(links.find(first.ticket()).get(5, TimeUnit.SECONDS)).isEmpty();
    assertThat(links.find(second.ticket()).get(5, TimeUnit.SECONDS)).isEmpty();
  }

  @Test
  void reconciliationDoesNotReuseCaseIdsReservedByAnotherServer() throws Exception {
    var first = insertForLink(store, ALICE, "SUP-91");
    var second = insertForLink(store, BOB, "SUP-92");
    var other = insertForLink(new JooqTicketStore(database, "other"), BOB, "SUP-92");
    var links = new JooqSupportTicketLinks(database);
    var reviewed =
        links.preview(new Reconciliation("test", List.of(first, second))).get(5, TimeUnit.SECONDS);
    links.link(other.ticket(), other.caseId()).get(5, TimeUnit.SECONDS);

    assertThatThrownBy(() -> links.reconcile(reviewed).get(5, TimeUnit.SECONDS))
        .hasRootCauseMessage("A staged Support link conflicts with an existing link");
    assertThat(links.find(first.ticket()).get(5, TimeUnit.SECONDS)).isEmpty();
  }

  private static StagedLink insertForLink(JooqTicketStore store, UUID reporter, String caseId)
      throws Exception {
    var inserted =
        store
            .insert(
                new TicketDraft(reporter, TicketCategory.CHAT, "fixture", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var key = LegacyTicket.from(inserted);
    return new StagedLink(key, key.submissionId(), new CaseId(caseId));
  }

  @Test
  void savingPersistsStatusPriorityAndClaimer() throws Exception {
    var inserted =
        store
            .insert(new TicketDraft(ALICE, TicketCategory.CHEAT, "fly hack", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var claimed =
        switch (inserted.claim(BOB, NOW.plusSeconds(5))) {
          case Result.Ok<Ticket, TicketError>(var ticket) -> ticket;
          case Result.Err<Ticket, TicketError>(var error) ->
              throw new AssertionError("expected claim to succeed, got " + error);
        };

    store.save(claimed).get(5, TimeUnit.SECONDS);

    var found = store.find(inserted.id()).get(5, TimeUnit.SECONDS).orElseThrow();
    assertThat(found.status()).isEqualTo(TicketStatus.CLAIMED);
    assertThat(found.claimer()).contains(BOB);
    assertThat(found.updatedAt()).isEqualTo(NOW.plusSeconds(5));
  }

  @Test
  void listingHonorsTheFilter() throws Exception {
    var first =
        store
            .insert(new TicketDraft(ALICE, TicketCategory.GRIEF, "grief", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var second =
        store
            .insert(new TicketDraft(BOB, TicketCategory.CHAT, "spam", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var claimed =
        switch (second.claim(BOB, NOW)) {
          case Result.Ok<Ticket, TicketError>(var ticket) -> ticket;
          case Result.Err<Ticket, TicketError>(var error) ->
              throw new AssertionError("expected claim to succeed, got " + error);
        };
    store.save(claimed).get(5, TimeUnit.SECONDS);

    assertThat(store.list(TicketFilter.open()).get(5, TimeUnit.SECONDS))
        .extracting(t -> t.id())
        .containsExactly(first.id());
    assertThat(store.list(TicketFilter.claimedBy(BOB)).get(5, TimeUnit.SECONDS))
        .extracting(t -> t.id())
        .containsExactly(second.id());
  }

  @Test
  void commentsRoundTripInOrder() throws Exception {
    var inserted =
        store
            .insert(new TicketDraft(ALICE, TicketCategory.OTHER, "help", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);

    store
        .addComment(inserted.id(), new CommentDraft(ALICE, false, "more detail"), NOW)
        .get(5, TimeUnit.SECONDS);
    store
        .addComment(inserted.id(), new CommentDraft(BOB, true, "staff note"), NOW)
        .get(5, TimeUnit.SECONDS);

    var comments = store.comments(inserted.id()).get(5, TimeUnit.SECONDS);
    assertThat(comments).extracting(c -> c.body()).containsExactly("more detail", "staff note");
    assertThat(comments.get(1).staffOnly()).isTrue();
  }

  @Test
  void triageRoundTripsAndReplaces() throws Exception {
    var inserted =
        store
            .insert(new TicketDraft(ALICE, TicketCategory.GRIEF, "grief", Optional.empty()), NOW)
            .get(5, TimeUnit.SECONDS);
    var first = new Triage(TicketPriority.NORMAL, List.of(), "some damage", "looking into it", NOW);
    var second =
        new Triage(TicketPriority.URGENT, List.of(inserted.id()), "big damage", "on it", NOW);

    store.saveTriage(inserted.id(), first).get(5, TimeUnit.SECONDS);
    assertThat(store.find(inserted.id()).get(5, TimeUnit.SECONDS).orElseThrow().triage())
        .contains(first);

    store.saveTriage(inserted.id(), second).get(5, TimeUnit.SECONDS);
    assertThat(store.find(inserted.id()).get(5, TimeUnit.SECONDS).orElseThrow().triage())
        .contains(second);
  }
}
