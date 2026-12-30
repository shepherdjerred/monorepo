package com.shepherdjerred.thestorm.tickets.adapter.http;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.shepherdjerred.thestorm.tickets.app.SupportTickets;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import com.shepherdjerred.thestorm.tickets.domain.CommentDraft;
import com.shepherdjerred.thestorm.tickets.domain.TicketCategory;
import com.shepherdjerred.thestorm.tickets.domain.TicketDraft;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** HTTP adapter for the scoped Support requester API. All network calls are asynchronous. */
public final class SupportTicketClient implements SupportTickets, AutoCloseable {
  private static final String INTAKE = "adapters.ingest";
  private static final String HISTORY = "adapters.history";
  private static final String DETAIL = "adapters.get";
  private static final Duration TIMEOUT = Duration.ofSeconds(10);
  private static final long MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

  private final HttpClient client;
  private final URI origin;
  private final String bearer;
  private final Environment environment;
  private final TicketConfig settings;

  public enum Environment {
    PRODUCTION("prod"),
    BETA("beta");

    private final String id;

    Environment(String id) {
      this.id = id;
    }

    String id() {
      return id;
    }
  }

  /**
   * {@code bearer} must be provisioned for this environment's TSMC Minecraft adapter. It is held
   * only by this server-side client.
   */
  public SupportTicketClient(
      URI origin, String bearer, Environment environment, TicketConfig settings) {
    if (!isOrigin(origin)) throw new IllegalArgumentException("Invalid Support origin");
    if (!bearer.matches("[!-~]+")) {
      throw new IllegalArgumentException("Invalid Support adapter credential");
    }
    this.origin = origin;
    this.bearer = bearer;
    this.environment = environment;
    this.settings = settings;
    client =
        HttpClient.newBuilder()
            .followRedirects(HttpClient.Redirect.NEVER)
            .connectTimeout(Duration.ofSeconds(4))
            .build();
  }

  private static boolean isOrigin(URI value) {
    return ("http".equals(value.getScheme()) || "https".equals(value.getScheme()))
        && value.getHost() != null
        && value.getUserInfo() == null
        && value.getRawQuery() == null
        && value.getRawFragment() == null
        && ("".equals(value.getRawPath()) || "/".equals(value.getRawPath()));
  }

  @Override
  public CompletableFuture<Optional<Receipt>> file(
      UUID submissionId, String playerName, TicketDraft draft) {
    var scope = requesterScope(draft.reporter());
    scope
        .put("requester", playerName)
        .put("eventId", sourceKey("ticket", submissionId))
        .put("conversationId", conversation(submissionId))
        .put("title", "Minecraft ticket · " + draft.category().id())
        .put("body", draft.summary())
        .put("kind", draft.category() == TicketCategory.FEEDBACK ? "idea" : "question");
    var context =
        scope
            .putObject("context")
            .put("server", settings.serverId())
            .put("category", draft.category().id());
    draft
        .location()
        .ifPresent(location ->
            context.put(
                "location",
                location.world() + " " + location.x() + " " + location.y() + " " + location.z()));
    return submit(scope);
  }

  @Override
  public CompletableFuture<List<Case>> history(UUID playerId) {
    return query(HISTORY, requesterScope(playerId), false, SupportTicketJson::history)
        .thenApply(Optional::orElseThrow);
  }

  @Override
  public CompletableFuture<Optional<Case>> view(UUID playerId, CaseId caseId) {
    return query(
        DETAIL,
        requesterScope(playerId).put("id", caseId.value()),
        true,
        row -> {
          var result = SupportTicketJson.ticket(row);
          if (!result.id().equals(caseId)) throw SupportTicketJson.invalid();
          return result;
        });
  }

  @Override
  public CompletableFuture<Optional<Receipt>> followUp(
      UUID eventId, PlayerIdentity player, CaseThread thread, String text) {
    var draft = new CommentDraft(player.id(), false, text);
    return submit(
        requesterScope(player.id())
            .put("requester", player.name())
            .put("eventId", sourceKey("comment", eventId))
            .put("caseId", thread.id().value())
            .put("conversationId", conversation(thread.submissionId()))
            .put("title", "Minecraft ticket update")
            .put("body", draft.body()));
  }

  private String conversation(UUID submissionId) {
    return "tsmc:" + sourceKey("ticket", submissionId);
  }

  private String sourceKey(String kind, UUID id) {
    return settings.serverId() + ":" + kind + ":" + id;
  }

  private ObjectNode requesterScope(UUID playerId) {
    return SupportTicketJson.JSON
        .createObjectNode()
        .put("product", "tsmc")
        .put("channel", "minecraft")
        .put("environment", environment.id())
        .put("requesterId", settings.serverId() + ":" + playerId);
  }

  private CompletableFuture<Optional<Receipt>> submit(ObjectNode input) {
    var request =
        request(INTAKE)
            .header("Content-Type", "application/json")
            .POST(
                HttpRequest.BodyPublishers.ofString(
                    SupportTicketJson.JSON.writeValueAsString(input)))
            .build();
    return send(request, false, SupportTicketJson::receipt).thenApply(Optional::orElseThrow);
  }

  private <T> CompletableFuture<Optional<T>> query(
      String procedure, ObjectNode input, boolean optional, Function<JsonNode, T> decode) {
    var query = URLEncoder.encode(SupportTicketJson.JSON.writeValueAsString(input), UTF_8);
    return send(request(procedure + "?input=" + query).GET().build(), optional, decode);
  }

  private HttpRequest.Builder request(String procedure) {
    return HttpRequest.newBuilder(origin.resolve("/trpc/" + procedure))
        .timeout(TIMEOUT)
        .header("Authorization", "Bearer " + bearer)
        .header("Accept", "application/json");
  }

  private <T> CompletableFuture<Optional<T>> send(
      HttpRequest request, boolean optional, Function<JsonNode, T> decode) {
    return client
        .sendAsync(
            request,
            _ ->
                HttpResponse.BodySubscribers.limiting(
                    HttpResponse.BodySubscribers.ofString(UTF_8), MAX_RESPONSE_BYTES))
        .thenApply(response -> readResponse(response, optional, decode));
  }

  private static <T> Optional<T> readResponse(
      HttpResponse<String> response, boolean optional, Function<JsonNode, T> decode) {
    var status = response.statusCode();
    if (status != 200 && !(optional && status == 404)) {
      throw new IllegalStateException("Support request failed with HTTP " + status);
    }
    try {
      var root = SupportTicketJson.JSON.readTree(response.body());
      if (status == 404
          && root.path("error").path("data").path("code").asString().equals("NOT_FOUND")) {
        return Optional.empty();
      }
      if (status != 200) throw SupportTicketJson.invalid();
      return Optional.of(decode.apply(root.required("result").required("data")));
    } catch (JacksonException | IllegalArgumentException | DateTimeParseException _) {
      // Parser and validation exceptions can include a fragment of the private response.
      throw SupportTicketJson.invalid();
    }
  }

  @Override
  public void close() {
    client.shutdownNow();
  }
}
