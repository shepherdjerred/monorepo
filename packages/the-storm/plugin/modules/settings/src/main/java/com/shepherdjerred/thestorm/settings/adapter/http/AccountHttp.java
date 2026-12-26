package com.shepherdjerred.thestorm.settings.adapter.http;

import java.io.IOException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Only the worker uses the blocking poll and acknowledgement calls. */
public final class AccountHttp implements AutoCloseable {

  private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);
  private static final int MAX_PAGE_BYTES = 64 * 1024;
  private final AccountEndpoint endpoint;
  private final HttpClient client =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();

  public AccountHttp(AccountEndpoint endpoint) {
    this.endpoint = endpoint;
  }

  List<AccountWire.Change> poll(Optional<UUID> after) throws IOException, InterruptedException {
    var path =
        "/internal/v1/changes" + after.map(cursor -> "?wait=0&after=" + cursor).orElse("?wait=30");
    var response =
        client.send(request(path).timeout(Duration.ofSeconds(40)).GET().build(), _ -> bounded());
    if (after.isPresent() && response.statusCode() == 404) return List.of();
    requireStatus(response.statusCode(), 200);
    return AccountWire.changes(response.body());
  }

  /** An unknown or already-excluded change has no pending operation to acknowledge. */
  void acknowledge(UUID id, AccountWire.Ack ack) throws IOException, InterruptedException {
    var response =
        client.send(
            request("/internal/v1/changes/" + id + "/ack")
                .timeout(REQUEST_TIMEOUT)
                .POST(HttpRequest.BodyPublishers.ofString(ack.json()))
                .build(),
            HttpResponse.BodyHandlers.discarding());
    var status = response.statusCode();
    if (status != 404 && status != 409) requireStatus(status, 204);
  }

  public CompletableFuture<Void> snapshot(UUID player, AccountWire.Snapshot snapshot) {
    var request =
        request("/internal/v1/players/" + player + "/settings")
            .timeout(REQUEST_TIMEOUT)
            .PUT(HttpRequest.BodyPublishers.ofString(snapshot.json()))
            .build();
    return client
        .sendAsync(request, _ -> bounded())
        .thenAccept(response -> {
          if (response.statusCode() != 204) {
            throw new IllegalStateException(
                "Storm Account returned HTTP %d: %s"
                    .formatted(response.statusCode(), response.body()));
          }
        });
  }

  private static HttpResponse.BodySubscriber<String> bounded() {
    return HttpResponse.BodySubscribers.limiting(
        HttpResponse.BodySubscribers.ofString(StandardCharsets.UTF_8), MAX_PAGE_BYTES);
  }

  private HttpRequest.Builder request(String path) {
    return HttpRequest.newBuilder(endpoint.internalOrigin().resolve(path))
        .header("Authorization", "Bearer " + endpoint.bearer())
        .header("Content-Type", "application/json");
  }

  private static void requireStatus(int actual, int expected) {
    if (actual != expected)
      throw new IllegalStateException("Storm Account returned HTTP " + actual);
  }

  @Override
  public void close() {
    client.shutdownNow();
  }
}
