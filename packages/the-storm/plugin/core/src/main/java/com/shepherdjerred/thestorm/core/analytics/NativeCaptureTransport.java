package com.shepherdjerred.thestorm.core.analytics;

import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import tools.jackson.databind.json.JsonMapper;

/** Posts durable event payloads to first-party `/v1/capture`. */
final class NativeCaptureTransport implements AnalyticsTransport {
  private final AnalyticsBootstrap bootstrap;
  private final JsonMapper json = JsonMapper.builder().build();
  private final HttpClient client =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();

  NativeCaptureTransport(AnalyticsBootstrap bootstrap) {
    this.bootstrap = bootstrap;
  }

  @Override
  public CompletableFuture<Void> send(List<AnalyticsStore.Pending> batch) {
    var body =
        json.writeValueAsString(
            Map.of(
                "token",
                bootstrap.writeToken(),
                "batch",
                batch.stream().map(event -> json.readTree(event.payload())).toList()));
    var request =
        HttpRequest.newBuilder(bootstrap.host().resolve("/v1/capture"))
            .timeout(Duration.ofSeconds(5))
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build();
    return client
        .sendAsync(request, HttpResponse.BodyHandlers.discarding())
        .handle((response, failure) -> {
          if (failure != null) {
            throw new AnalyticsTransportException(
                "Analytics capture request failed", AnalyticsTransportException.unwrap(failure));
          }
          if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw new AnalyticsTransportException(response.statusCode());
          }
          return (Void) null;
        });
  }

  @Override
  public void close() {
    client.shutdownNow();
  }
}
