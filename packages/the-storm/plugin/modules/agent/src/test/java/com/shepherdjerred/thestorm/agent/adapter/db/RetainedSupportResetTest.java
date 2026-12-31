package com.shepherdjerred.thestorm.agent.adapter.db;

import static com.shepherdjerred.thestorm.agent.adapter.db.generated.Tables.AGENT_DECISION;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.agent.domain.DecisionAction;
import com.shepherdjerred.thestorm.agent.domain.DecisionDraft;
import com.shepherdjerred.thestorm.agent.domain.Offense;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.tickets.adapter.db.JooqSupportTicketLinks;
import com.shepherdjerred.thestorm.tickets.adapter.db.JooqTicketStore;
import com.shepherdjerred.thestorm.tickets.adapter.db.SupportTicketFence;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketResetClient;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseId;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import com.shepherdjerred.thestorm.tickets.domain.CommentDraft;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class RetainedSupportResetTest {
  private static final UUID SUBJECT = UUID.fromString("00000000-0000-0000-0000-00000000000a");
  private static final UUID OTHER = UUID.fromString("00000000-0000-0000-0000-00000000000b");
  private static final Instant NOW = Instant.parse("2020-01-01T00:00:00Z");

  @TempDir Path directory;

  @Test
  void retriesEraseTheSelectedServersTicketsAndDecisionsAfterSupportConfirms() throws Exception {
    var file = directory.resolve("retained.db");
    try (var database = StormDatabase.open(file);
        var receiver = new Receiver()) {
      database.migrate("tickets", getClass().getClassLoader());
      database.migrate("agent", getClass().getClassLoader());
      var mine = new JooqTicketStore(database, "test");
      var unrelated = new JooqTicketStore(database, "other");
      var owned = await(mine.insert(ticket(SUBJECT), NOW));
      var otherTicket = await(mine.insert(ticket(OTHER), NOW));
      var differentTenant = await(unrelated.insert(ticket(SUBJECT), NOW));
      await(
          mine.addComment(otherTicket.id(), new CommentDraft(SUBJECT, true, "subject note"), NOW));
      var publicComment =
          await(
              mine.addComment(
                  otherTicket.id(), new CommentDraft(OTHER, false, "preserved public reply"), NOW));
      var decisions = new JooqDecisionLog(database, "test");
      var ownerDecision = await(decisions.record(decision(OTHER, owned.id()), NOW));
      var reviewed = await(decisions.record(decision(OTHER, otherTicket.id()), NOW));
      await(decisions.overturn(reviewed.id(), SUBJECT, NOW));
      var preserved = await(decisions.record(decision(OTHER, otherTicket.id()), NOW));
      var otherDecisions = new JooqDecisionLog(database, "other");
      var foreign = await(otherDecisions.record(decision(SUBJECT, differentTenant.id()), NOW));
      var run = "fe9ac310-fef5-4fbc-8777-6ad3027518be";
      SupportTicketFence.main(new String[] {"freeze", "test", file.toString(), run});
      var keeper = new com.shepherdjerred.thestorm.tickets.adapter.db.JooqPlayerReset(database);
      try (var client = receiver.client(Environment.BETA);
          var wrong = receiver.client(Environment.PRODUCTION)) {
        assertThatThrownBy(
                () -> await(keeper.resetRetained(client, SUBJECT, JooqPlayerReset::eraseRetained)))
            .hasRootCauseMessage(
                "Support is not authoritative for this ticket environment and server");
        assertThat(receiver.requests.get()).isZero();
        await(
            database.write(dsl ->
                dsl.execute(
                    "INSERT INTO ticket_support_authority VALUES (?, ?, ?, ?)",
                    "test",
                    "beta",
                    run,
                    "a".repeat(64))));
        assertThatThrownBy(
                () -> await(keeper.resetRetained(wrong, SUBJECT, JooqPlayerReset::eraseRetained)))
            .hasRootCauseMessage(
                "Support is not authoritative for this ticket environment and server");
        assertThatThrownBy(
                () -> await(keeper.resetRetained(client, SUBJECT, JooqPlayerReset::eraseRetained)))
            .hasRootCauseMessage("Invalid Support erasure receipt");
        assertThat(await(mine.find(owned.id()))).isPresent();
        assertThat(await(decisions.find(ownerDecision.id()))).isPresent();
        assertThatThrownBy(() ->
                await(
                    keeper.resetRetained(
                        client,
                        SUBJECT,
                        (dsl, server, player) -> {
                          JooqPlayerReset.eraseRetained(dsl, server, player);
                          dsl.deleteFrom(AGENT_DECISION)
                              .where(AGENT_DECISION.ID.eq(Math.toIntExact(preserved.id())))
                              .execute();
                        })))
            .hasStackTraceContaining("Ticket history is frozen for Support export");
        assertThat(await(decisions.find(ownerDecision.id()))).isPresent();
        await(keeper.resetRetained(client, SUBJECT, JooqPlayerReset::eraseRetained));
        await(keeper.resetRetained(client, SUBJECT, JooqPlayerReset::eraseRetained));
      }
      assertThat(receiver.requests.get()).isEqualTo(4);
      assertThat(await(mine.find(owned.id()))).isEmpty();
      assertThat(await(mine.comments(otherTicket.id()))).containsExactly(publicComment);
      assertThat(await(unrelated.find(differentTenant.id()))).contains(differentTenant);
      assertThat(await(decisions.recent(10))).containsExactly(preserved);
      assertThat(await(otherDecisions.recent(10))).containsExactly(foreign);
      var permitCount =
          await(
              database.read(
                  dsl -> dsl.fetchCount(org.jooq.impl.DSL.table("ticket_support_erasure"))));
      assertThat(permitCount).isZero();
    }
  }

  private static TicketDraft ticket(UUID author) {
    return new TicketDraft(author, TicketCategory.GRIEF, "synthetic ticket", Optional.empty());
  }

  @Test
  void authoritativeDecisionWritesPreserveTheReviewQueueAndRejectStaleWriters() throws Exception {
    var file = directory.resolve("reviews.db");
    try (var database = StormDatabase.open(file)) {
      database.migrate("tickets", getClass().getClassLoader());
      database.migrate("agent", getClass().getClassLoader());
      var legacy = new JooqDecisionLog(database, "test");
      var ticketStore = new JooqTicketStore(database, "test");
      var original = await(ticketStore.insert(ticket(SUBJECT), NOW));
      var previous = await(legacy.record(escalation(SUBJECT, original.id()), NOW));
      var foreign = await(new JooqDecisionLog(database, "other").record(escalation(OTHER, 1), NOW));
      var run = "c456336a-cf61-4716-af88-d22904fe9b00";
      SupportTicketFence.main(new String[] {"freeze", "test", file.toString(), run});
      var newLog = JooqDecisionLog.forSupport(database, "test", "beta");
      var wrongStage = JooqDecisionLog.forSupport(database, "test", "prod");
      var links = new JooqSupportTicketLinks(database);
      var reserved = await(links.reserve("test", UUID.randomUUID(), NOW));
      var next = escalation(OTHER, reserved.number());
      assertThatThrownBy(() -> await(newLog.record(next, NOW)))
          .hasRootCauseMessage("A Support case receipt is required to log this decision");
      await(links.linkReserved(reserved, new CaseId("SUP-10")));
      assertThatThrownBy(() -> await(newLog.record(next, NOW)))
          .hasRootCauseMessage(
              "Support is not authoritative for this agent environment and server");
      await(
          database.write(dsl ->
              dsl.execute(
                  "INSERT INTO ticket_support_authority VALUES (?, ?, ?, ?)",
                  "test",
                  "beta",
                  run,
                  "b".repeat(64))));
      assertThatThrownBy(() -> await(wrongStage.endorse(previous.id(), OTHER, NOW)))
          .hasRootCauseMessage(
              "Support is not authoritative for this agent environment and server");
      assertThatThrownBy(() -> await(legacy.record(next, NOW)))
          .hasStackTraceContaining("Ticket history is frozen for Support export");
      assertThatThrownBy(() -> await(legacy.endorse(previous.id(), OTHER, NOW)))
          .hasStackTraceContaining("Ticket history is frozen for Support export");
      assertThat(await(newLog.endorse(foreign.id(), SUBJECT, NOW))).isFalse();

      var current = await(newLog.record(next, NOW));
      assertThat(await(newLog.escalations(10))).containsExactly(current, previous);
      assertThat(await(newLog.decisionsForTicket(reserved.number()))).containsExactly(current);
      assertThat(await(newLog.endorse(previous.id(), OTHER, NOW))).isTrue();
      assertThat(await(newLog.overturn(current.id(), SUBJECT, NOW))).isTrue();
      assertThat(await(newLog.escalations(10))).isEmpty();
      assertThat(await(newLog.find(previous.id())).orElseThrow().endorsedBy()).contains(OTHER);
      assertThat(await(newLog.find(current.id())).orElseThrow().overturnedBy()).contains(SUBJECT);
      var permits =
          await(
              database.read(
                  dsl -> dsl.fetchCount(org.jooq.impl.DSL.table("agent_support_decision_write"))));
      assertThat(permits).isZero();
      assertThat(await(new JooqDecisionLog(database, "other").escalations(10)))
          .containsExactly(foreign);
    }
  }

  private static DecisionDraft escalation(UUID player, long ticket) {
    return new DecisionDraft(
        player,
        Offense.GRIEF,
        Optional.of(ticket),
        "review",
        0.9,
        "test-model",
        DecisionAction.ESCALATE,
        false,
        false,
        Optional.empty(),
        0L,
        "synthetic evidence");
  }

  private static DecisionDraft decision(UUID player, long ticket) {
    return new DecisionDraft(
        player,
        Offense.GRIEF,
        Optional.of(ticket),
        "review",
        0.9,
        "test-model",
        DecisionAction.WARN,
        false,
        false,
        Optional.empty(),
        0L,
        "synthetic evidence");
  }

  private static <T> T await(CompletableFuture<T> result) throws Exception {
    return result.get(5, TimeUnit.SECONDS);
  }

  private static final class Receiver implements AutoCloseable {
    private final HttpServer server;
    private final AtomicInteger requests = new AtomicInteger();

    private Receiver() throws java.io.IOException {
      server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
      server.createContext(
          "/trpc/adapters.tsmcErase",
          exchange -> {
            try (exchange) {
              var request =
                  new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
              if (!request.contains(SUBJECT.toString())
                  || !request.contains("\"server\":\"test\"")) {
                exchange.sendResponseHeaders(400, -1);
                return;
              }
              var response =
                  requests.incrementAndGet() == 1
                      ? "{\"result\":{\"data\":{}}}"
                      : """
                      {"result":{"data":{"erasedCases":1,"clearedClaims":0,"erasedComments":1,"updatedEvidence":1}}}
                      """;
              var body = response.getBytes(StandardCharsets.UTF_8);
              exchange.sendResponseHeaders(200, body.length);
              exchange.getResponseBody().write(body);
            }
          });
      server.start();
    }

    private SupportTicketResetClient client(Environment environment) {
      var address = server.getAddress();
      var origin = URI.create("http://%s:%d".formatted(address.getHostString(), address.getPort()));
      return new SupportTicketResetClient(
          origin, "synthetic", environment, new TicketConfig(1, "test"));
    }

    @Override
    public void close() {
      server.stop(0);
    }
  }
}
