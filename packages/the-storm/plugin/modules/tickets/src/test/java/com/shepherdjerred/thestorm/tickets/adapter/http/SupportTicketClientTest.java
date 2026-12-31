package com.shepherdjerred.thestorm.tickets.adapter.http;

import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseId;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.CaseThread;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.MessageKind;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.PlayerIdentity;
import com.shepherdjerred.thestorm.tickets.app.SupportTickets.State;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import com.shepherdjerred.thestorm.tickets.domain.TicketLocation;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.URLDecoder;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutionException;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;

final class SupportTicketClientTest {
  private static final UUID PLAYER = UUID.fromString("d217996c-1661-4a38-82fd-c188139957f4");
  private static final UUID SUBMISSION = UUID.fromString("24dfc977-f389-4cd6-9eba-e9dce37df875");
  private static final UUID COMMENT = UUID.fromString("2b113aa1-0ff8-4824-bbb9-023840890677");
  private static final CaseId ID = new CaseId("SUP-429");
  private static final String AUTH = "Bearer fixture-tsmc-credential";
  private static final String RECEIPT =
      "{\"result\":{\"data\":{\"id\":\"SUP-429\",\"revision\":1}}}";
  private static final String CASE =
      """
      {"id":"SUP-429","title":"Town marker","state":"waiting-on-customer",
       "createdAt":"2026-12-28T23:50:00.000Z","updatedAt":"2026-12-29T00:00:00.000Z",
       "messages":[{"id":"msg0","kind":"inbound","author":"Finch",
       "body":"Can we pin our town?","createdAt":"2026-12-28T23:50:00.000Z"},
       {"id":"msg1","kind":"reply","author":"Support operator",
       "body":"Which map?","createdAt":"2026-12-29T00:00:00.000Z"}]}
      """;

  private record Request(
      String method, String path, @org.jspecify.annotations.Nullable String auth, JsonNode input) {}

  private record Reply(int status, String body) {
    static Reply ok(String body) {
      return new Reply(200, body);
    }
  }

  private record Server(
      HttpServer server, SupportTicketClient client, ConcurrentLinkedQueue<Request> requests)
      implements AutoCloseable {
    SupportTicketResetClient resetClient() {
      return new SupportTicketResetClient(
          origin(server),
          "fixture-tsmc-erase-credential",
          SupportTicketClient.Environment.BETA,
          new TicketConfig(15, "survival"));
    }

    @Override
    public void close() {
      try {
        client.close();
      } finally {
        server.stop(0);
      }
    }
  }

  @Test
  void filesFromTheVerifiedReporterWithTheSameSourceEventOnRetry() throws Exception {
    try (var fixture = server(Reply.ok(RECEIPT), Reply.ok(RECEIPT))) {
      var report =
          new TicketDraft(
              PLAYER,
              TicketCategory.FEEDBACK,
              "Can we pin our town?",
              Optional.of(new TicketLocation("world", 12, 64, -75)));

      var first = fixture.client().file(SUBMISSION, "Finch", report).get(10, SECONDS);
      var repeat = fixture.client().file(SUBMISSION, "Finch", report).get(10, SECONDS);
      assertThat(first.orElseThrow().id()).isEqualTo(ID);
      assertThat(repeat).isEqualTo(first);
      var requests = List.copyOf(fixture.requests());
      assertThat(requests).hasSize(2);
      var sent = requests.getFirst();
      assertThat(requests.get(1)).isEqualTo(sent);
      assertThat(sent.method()).isEqualTo("POST");
      assertThat(sent.path()).isEqualTo("/trpc/adapters.ingest");
      assertThat(sent.auth()).isEqualTo(AUTH);
      assertThat(sent.input().path("environment").asString()).isEqualTo("beta");
      assertThat(sent.input().path("requesterId").asString()).isEqualTo("survival:%s", PLAYER);
      assertThat(sent.input().path("product").asString()).isEqualTo("tsmc");
      assertThat(sent.input().path("channel").asString()).isEqualTo("minecraft");
      assertThat(sent.input().path("eventId").asString())
          .isEqualTo("survival:ticket:%s", SUBMISSION);
      assertThat(sent.input().path("kind").asString()).isEqualTo("idea");
      assertThat(sent.input().path("context").path("server").asString()).isEqualTo("survival");
      assertThat(sent.input().path("context").path("category").asString()).isEqualTo("feedback");
      assertThat(sent.input().path("context").path("location").asString())
          .isEqualTo("world 12 64 -75");
    }
  }

  @Test
  void readsRequesterHistoryAndSendsFollowUpToTheSameThread() throws Exception {
    try (var fixture =
        server(Reply.ok(data("[" + CASE + "]")), Reply.ok(data(CASE)), Reply.ok(RECEIPT))) {
      var history = fixture.client().history(PLAYER).get(10, SECONDS);
      assertThat(history).hasSize(1);
      var item = history.getFirst();
      assertThat(item.id()).isEqualTo(ID);
      assertThat(item.progress().state()).isEqualTo(State.WAITING_ON_CUSTOMER);
      assertThat(item.messages().getLast().kind()).isEqualTo(MessageKind.REPLY);
      assertThat(item.messages().getLast().text().body()).isEqualTo("Which map?");
      var detail = fixture.client().view(PLAYER, ID).get(10, SECONDS);
      assertThat(detail).contains(item);

      fixture
          .client()
          .followUp(
              COMMENT,
              new PlayerIdentity(PLAYER, "Finch"),
              new CaseThread(ID, SUBMISSION),
              "The survival map.")
          .get(10, SECONDS);
      var requests = List.copyOf(fixture.requests());
      assertThat(requests)
          .extracting(Request::path)
          .containsExactly("/trpc/adapters.history", "/trpc/adapters.get", "/trpc/adapters.ingest");
      assertThat(requests)
          .allSatisfy(request ->
              assertThat(request.input().path("requesterId").asString())
                  .isEqualTo("survival:%s", PLAYER));
      assertThat(requests.get(1).input().path("id").asString()).isEqualTo(ID.value());
      var followUp = requests.getLast().input();
      assertThat(followUp.path("caseId").asString()).isEqualTo(ID.value());
      assertThat(followUp.path("eventId").asString()).isEqualTo("survival:comment:%s", COMMENT);
      assertThat(followUp.path("conversationId").asString())
          .isEqualTo("tsmc:survival:ticket:%s", SUBMISSION);
      assertThat(followUp.path("body").asString()).isEqualTo("The survival map.");
    }
  }

  @Test
  void hidesMissingCasesAndNeverEchoesRejectedReplyContent() throws Exception {
    var absent = new Reply(404, "{\"error\":{\"data\":{\"code\":\"NOT_FOUND\"}}}");
    var denied = new Reply(403, "{\"error\":{\"message\":\"fixture private body\"}}");
    var malformed = Reply.ok(data(CASE.replace("\"reply\"", "\"note\"")));
    try (var fixture = server(absent, denied, malformed, Reply.ok(data("{\"deleted\":true}")))) {
      assertThat(fixture.client().view(PLAYER, ID).get(10, SECONDS)).isEmpty();
      assertThatThrownBy(() -> fixture.client().view(PLAYER, ID).get(10, SECONDS))
          .isInstanceOf(ExecutionException.class)
          .hasRootCauseMessage("Support request failed with HTTP 403");
      assertThatThrownBy(() -> fixture.client().view(PLAYER, ID).get(10, SECONDS))
          .isInstanceOf(ExecutionException.class)
          .hasRootCauseMessage("Invalid Support requester response");
      var erased =
          fixture
              .client()
              .file(
                  SUBMISSION,
                  "Finch",
                  new TicketDraft(PLAYER, TicketCategory.OTHER, "A question", Optional.empty()))
              .get(10, SECONDS);
      assertThat(erased).isEmpty();
    }
  }

  @Test
  void stripsPrivateValuesOutOfParseFailures() throws Exception {
    var date = Reply.ok(data(CASE.replace("2026-12-28T23:50:00.000Z", "fixture private date")));
    var json = Reply.ok("fixture private malformed JSON");
    try (var fixture = server(date, json)) {
      for (var ignored : List.of(date, json)) {
        assertThatThrownBy(() -> fixture.client().view(PLAYER, ID).get(10, SECONDS))
            .isInstanceOf(ExecutionException.class)
            .hasRootCauseMessage("Invalid Support requester response");
      }
    }
  }

  @Test
  void resetsOneScopedPlayerWithTheSeparateCredential() throws Exception {
    var receipt =
        Reply.ok(
            data(
                """
                {"erasedCases":2,"clearedClaims":1,"erasedComments":3,"updatedEvidence":4}
                """));
    var replay =
        Reply.ok(
            data(
                """
                {"erasedCases":0,"clearedClaims":0,"erasedComments":0,"updatedEvidence":0}
                """));
    try (var fixture = server(receipt, replay);
        var reset = fixture.resetClient()) {
      reset.reset(PLAYER).get(10, SECONDS);
      reset.reset(PLAYER).get(10, SECONDS);

      var requests = List.copyOf(fixture.requests());
      assertThat(requests).hasSize(2);
      var sent = requests.getFirst();
      assertThat(requests.getLast()).isEqualTo(sent);
      assertThat(sent.method()).isEqualTo("POST");
      assertThat(sent.path()).isEqualTo("/trpc/adapters.tsmcErase");
      assertThat(sent.auth()).isEqualTo("Bearer fixture-tsmc-erase-credential");
      assertThat(sent.input().size()).isEqualTo(3);
      assertThat(sent.input().path("environment").asString()).isEqualTo("beta");
      assertThat(sent.input().path("server").asString()).isEqualTo("survival");
      assertThat(sent.input().path("playerId").asString()).isEqualTo(PLAYER.toString());
    }
  }

  @Test
  void failsResetClosedWithoutDisclosingTheReceiversResponse() throws Exception {
    var denied = new Reply(403, "{\"error\":{\"message\":\"fixture private body\"}}");
    var malformed =
        Reply.ok(
            data(
                """
                {"erasedCases":0,"clearedClaims":0,"erasedComments":-1,"updatedEvidence":0}
                """));
    try (var fixture = server(denied, malformed);
        var reset = fixture.resetClient()) {
      assertThatThrownBy(() -> reset.reset(PLAYER).get(10, SECONDS))
          .isInstanceOf(ExecutionException.class)
          .hasRootCauseMessage("Support request failed with HTTP 403");
      assertThatThrownBy(() -> reset.reset(PLAYER).get(10, SECONDS))
          .isInstanceOf(ExecutionException.class)
          .hasRootCauseMessage("Invalid Support erasure receipt");
      assertThat(fixture.requests()).hasSize(2);
    }
  }

  private static String data(String content) {
    return "{\"result\":{\"data\":" + content + "}}";
  }

  private static Server server(Reply... replies) throws IOException {
    var script = new ConcurrentLinkedQueue<>(List.of(replies));
    var requests = new ConcurrentLinkedQueue<Request>();
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext("/trpc/", exchange -> respond(exchange, requests, script.remove()));
    server.start();
    return new Server(
        server,
        new SupportTicketClient(
            origin(server),
            "fixture-tsmc-credential",
            SupportTicketClient.Environment.BETA,
            new TicketConfig(15, "survival")),
        requests);
  }

  private static URI origin(HttpServer server) {
    return URI.create("http://127.0.0.1:" + server.getAddress().getPort());
  }

  private static void respond(
      HttpExchange exchange, ConcurrentLinkedQueue<Request> requests, Reply reply)
      throws IOException {
    try (exchange) {
      var url = exchange.getRequestURI();
      var input =
          exchange.getRequestMethod().equals("POST")
              ? new String(exchange.getRequestBody().readAllBytes(), UTF_8)
              : URLDecoder.decode(url.getRawQuery().substring("input=".length()), UTF_8);
      requests.add(
          new Request(
              exchange.getRequestMethod(),
              url.getPath(),
              exchange.getRequestHeaders().getFirst("Authorization"),
              SupportTicketJson.JSON.readTree(input)));
      var body = reply.body().getBytes(UTF_8);
      exchange.getResponseHeaders().set("Content-Type", "application/json");
      exchange.sendResponseHeaders(reply.status(), body.length);
      exchange.getResponseBody().write(body);
    }
  }
}
