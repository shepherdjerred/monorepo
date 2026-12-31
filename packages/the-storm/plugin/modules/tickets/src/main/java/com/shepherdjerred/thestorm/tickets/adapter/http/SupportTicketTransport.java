package com.shepherdjerred.thestorm.tickets.adapter.http;

import static java.nio.charset.StandardCharsets.UTF_8;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.format.DateTimeParseException;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/** The server-side Support tRPC transport for one operation credential. */
final class SupportTicketTransport implements AutoCloseable {
  private static final Duration TIMEOUT = Duration.ofSeconds(10);
  private static final long MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
  private final HttpClient client;
  private final URI origin;
  private final String bearer;

  SupportTicketTransport(URI origin, String bearer) {
    if (!isOrigin(origin)) throw new IllegalArgumentException("Invalid Support origin");
    if (!bearer.matches("[!-~]+")) {
      throw new IllegalArgumentException("Invalid Support adapter credential");
    }
    this.origin = origin;
    this.bearer = bearer;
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

  <T> CompletableFuture<T> mutate(
      String procedure, ObjectNode input, Function<JsonNode, T> decode) {
    var request =
        request(procedure)
            .header("Content-Type", "application/json")
            .POST(
                HttpRequest.BodyPublishers.ofString(
                    SupportTicketJson.JSON.writeValueAsString(input)))
            .build();
    return send(request, false, decode).thenApply(Optional::orElseThrow);
  }

  <T> CompletableFuture<Optional<T>> query(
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
