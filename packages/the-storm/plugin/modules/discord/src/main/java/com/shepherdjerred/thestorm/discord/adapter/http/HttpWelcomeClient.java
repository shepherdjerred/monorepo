package com.shepherdjerred.thestorm.discord.adapter.http;

import com.shepherdjerred.thestorm.discord.app.WelcomeClient;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/**
 * Calls {@code storm-brain}'s {@code POST /v1/welcome} endpoint on a dedicated virtual-thread
 * executor with strict JSON validation both ways.
 */
public final class HttpWelcomeClient implements WelcomeClient, AutoCloseable {

  private static final int MAX_ONLINE = 50;
  private static final int MAX_RECENT = 10;
  private static final int MAX_ERROR_BODY = 400;

  private final JsonMapper json = JsonMapper.builder().build();
  private final JsonMapper answers =
      JsonMapper.builder()
          .enable(
              DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES,
              DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES,
              DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES,
              DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
          .build();
  private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
  private final HttpClient http;
  private final URI welcomeUri;
  private final String bearerToken;
  private final Duration timeout;

  public HttpWelcomeClient(URI baseUrl, String bearerToken, Duration timeout) {
    this.http = HttpClient.newBuilder().executor(executor).build();
    var base = baseUrl.toString().replaceAll("/+$", "");
    this.welcomeUri = URI.create(base + "/v1/welcome");
    this.bearerToken = bearerToken;
    this.timeout = timeout;
  }

  @Override
  public CompletableFuture<Response> generate(Request request) {
    var wire =
        new WireRequest(
            new WirePlayer(request.playerId(), clip(request.playerName(), 32)),
            request.onlinePlayers().stream()
                .filter(name -> !name.isBlank())
                .map(name -> clip(name, 32))
                .limit(MAX_ONLINE)
                .toList(),
            request.isRejoin(),
            request.recentWelcomes().stream()
                .filter(line -> !line.isBlank())
                .map(line -> clip(line, 256))
                .limit(MAX_RECENT)
                .toList());
    final String body;
    try {
      body = json.writeValueAsString(wire);
    } catch (RuntimeException error) {
      return CompletableFuture.failedFuture(
          new IllegalStateException("storm-brain welcome request could not be serialized", error));
    }
    var call =
        HttpRequest.newBuilder(welcomeUri)
            .timeout(timeout)
            .header("Authorization", "Bearer " + bearerToken)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build();
    return http.sendAsync(call, HttpResponse.BodyHandlers.ofString())
        .handle((response, failure) -> {
          if (failure != null) {
            throw new WelcomeClient.UpstreamException(
                "storm-brain welcome call failed", WelcomeClient.UpstreamException.unwrap(failure));
          }
          if (response.statusCode() != 200) {
            throw new WelcomeClient.UpstreamException(
                response.statusCode(),
                "storm-brain welcome returned HTTP "
                    + response.statusCode()
                    + ": "
                    + clip(response.body(), MAX_ERROR_BODY));
          }
          try {
            var parsed = answers.readValue(response.body(), WireResponse.class);
            if (parsed.message().isBlank()) {
              throw new IllegalStateException("storm-brain welcome returned a blank message");
            }
            return new Response(parsed.message().trim(), parsed.model(), parsed.costMicros());
          } catch (RuntimeException error) {
            throw new IllegalStateException("storm-brain welcome response was invalid", error);
          }
        });
  }

  @Override
  public void close() {
    executor.shutdownNow();
  }

  private static String clip(String value, int max) {
    return value.length() <= max ? value : value.substring(0, max);
  }

  private record WirePlayer(UUID id, String name) {}

  private record WireRequest(
      WirePlayer player,
      List<String> onlinePlayers,
      boolean isRejoin,
      List<String> recentWelcomes) {}

  private record WireResponse(String message, String model, long costMicros) {}
}
