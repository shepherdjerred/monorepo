package com.shepherdjerred.thestorm.stats.adapter.http;

import com.shepherdjerred.thestorm.core.metrics.DependencyHealth;
import com.shepherdjerred.thestorm.stats.adapter.network.LiveMapPresence;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import tools.jackson.databind.json.JsonMapper;

/**
 * Asynchronously publishes ephemeral hashed LiveMap player presence snapshots to {@code
 * /api/v1/livemap-presence}. Failures are reported as one outage and never thrown onto the main
 * thread.
 */
public final class HttpLiveMapPresencePublisher implements AutoCloseable {

  private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);
  private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);

  private final URI presenceUri;
  private final String bearerToken;
  private final DependencyHealth health;
  private final JsonMapper json = JsonMapper.builder().build();
  private final ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor();
  private final HttpClient client =
      HttpClient.newBuilder().executor(executor).connectTimeout(CONNECT_TIMEOUT).build();
  private volatile boolean closed;
  private CompletableFuture<Void> published = CompletableFuture.completedFuture(null);

  public HttpLiveMapPresencePublisher(StatsEndpoint endpoint, DependencyHealth health) {
    this.presenceUri = endpoint.ingestUri().resolve("/api/v1/livemap-presence");
    this.bearerToken = endpoint.bearerToken();
    this.health = health;
  }

  public URI presenceUri() {
    return presenceUri;
  }

  public synchronized CompletableFuture<Void> publish(LiveMapPresence.Payload payload) {
    // Latest snapshots replace the whole server's presence at Stats. A prior
    // request must finish before a privacy change can send its replacement.
    published =
        published.handleAsync(
            (ignored, failure) -> {
              execute(payload);
              return null;
            },
            executor);
    return published;
  }

  private void execute(LiveMapPresence.Payload payload) {
    try {
      var body = json.writeValueAsString(payload);
      var request =
          HttpRequest.newBuilder(presenceUri)
              .timeout(REQUEST_TIMEOUT)
              .header("Content-Type", "application/json")
              .header("Authorization", "Bearer " + bearerToken)
              .PUT(HttpRequest.BodyPublishers.ofString(body))
              .build();
      var response = client.send(request, HttpResponse.BodyHandlers.discarding());
      if (response.statusCode() == 200) {
        health.succeeded();
      } else {
        health.failed("storm-stats returned HTTP " + response.statusCode(), null);
      }
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
    } catch (IOException | RuntimeException failure) {
      // Closing cuts off a request in flight, which is not storm-stats failing.
      if (!closed) {
        health.failed("storm-stats did not answer", failure);
      }
    }
  }

  @Override
  public void close() {
    closed = true;
    client.shutdownNow();
    executor.close();
  }
}
