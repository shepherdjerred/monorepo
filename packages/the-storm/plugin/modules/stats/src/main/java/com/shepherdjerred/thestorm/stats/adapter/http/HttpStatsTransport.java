package com.shepherdjerred.thestorm.stats.adapter.http;

import com.shepherdjerred.thestorm.stats.app.RejectedEventsException;
import com.shepherdjerred.thestorm.stats.app.StatsTransport;
import com.shepherdjerred.thestorm.stats.app.StatsWire;
import java.io.IOException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.HashMap;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.jspecify.annotations.Nullable;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/** Sends {@link StatsWire.IngestBatch} JSON over HTTP using an owned virtual-thread executor. */
public final class HttpStatsTransport implements StatsTransport {

  private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
  private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);

  private final StatsEndpoint endpoint;
  private final JsonMapper json = JsonMapper.builder().build();
  private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
  private final HttpClient client =
      HttpClient.newBuilder().executor(executor).connectTimeout(CONNECT_TIMEOUT).build();

  public HttpStatsTransport(StatsEndpoint endpoint) {
    this.endpoint = endpoint;
  }

  private record Capabilities(
      boolean staffEvidence,
      boolean staffStanding,
      @Nullable Boolean insights,
      @Nullable Boolean connectionDiagnostics) {}

  @Override
  public CompletableFuture<Boolean> supportsConnectionDiagnostics() {
    return capabilities().thenApply(value -> Boolean.TRUE.equals(value.connectionDiagnostics()));
  }

  @Override
  public CompletableFuture<Boolean> supportsInsights() {
    return capabilities().thenApply(value -> Boolean.TRUE.equals(value.insights()));
  }

  @Override
  public CompletableFuture<Boolean> supportsStaffEvidence() {
    return capabilities().thenApply(Capabilities::staffEvidence);
  }

  @Override
  public CompletableFuture<Boolean> supportsStaffStanding() {
    return capabilities().thenApply(Capabilities::staffStanding);
  }

  private CompletableFuture<Capabilities> capabilities() {
    var uri = endpoint.ingestUri().resolve(endpoint.ingestUri().getPath() + "/capabilities");
    var request =
        HttpRequest.newBuilder(uri)
            .timeout(REQUEST_TIMEOUT)
            .header("Authorization", "Bearer " + endpoint.bearerToken())
            .GET()
            .build();
    return client
        .sendAsync(request, HttpResponse.BodyHandlers.ofString())
        .thenApply(response ->
            response.statusCode() == 200
                ? json.readValue(response.body(), Capabilities.class)
                : new Capabilities(false, false, false, false))
        .exceptionally(ignored -> new Capabilities(false, false, false, false));
  }

  @Override
  public CompletableFuture<Void> send(StatsWire.IngestBatch batch) {
    var payload = json.writeValueAsString(batch);
    var request =
        HttpRequest.newBuilder(endpoint.ingestUri())
            .timeout(REQUEST_TIMEOUT)
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer " + endpoint.bearerToken())
            .POST(HttpRequest.BodyPublishers.ofString(payload))
            .build();
    return CompletableFuture.runAsync(() -> execute(request), executor);
  }

  private void execute(HttpRequest request) {
    try {
      var response = client.send(request, HttpResponse.BodyHandlers.ofString());
      if (response.statusCode() == 400) {
        rejectedEvents(response.body())
            .ifPresent(rejected -> {
              throw rejected;
            });
      }
      if (response.statusCode() != 200) {
        throw new IllegalStateException(
            "storm-stats ingest returned HTTP " + response.statusCode());
      }
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException("storm-stats ingest interrupted", interrupted);
    } catch (IOException failure) {
      throw new IllegalStateException(
          "storm-stats ingest failed: " + failure.getMessage(), failure);
    }
  }

  /**
   * The refused events a 400 reply names. A reply without them, such as one about the batch itself,
   * is an ordinary failure.
   */
  private Optional<RejectedEventsException> rejectedEvents(String body) {
    var reasons = new HashMap<UUID, String>();
    try {
      for (var event : json.readTree(body).path("invalidEvents")) {
        reasons.put(
            UUID.fromString(event.required("eventId").asString()),
            event.required("reason").asString());
      }
    } catch (JacksonException | IllegalArgumentException malformed) {
      throw new IllegalStateException(
          "storm-stats ingest returned HTTP 400 with an unreadable body", malformed);
    }
    return reasons.isEmpty() ? Optional.empty() : Optional.of(new RejectedEventsException(reasons));
  }

  @Override
  public void close() {
    client.shutdownNow();
    executor.close();
  }
}
