package com.shepherdjerred.thestorm.settings.adapter.http;

import java.io.IOException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Only the worker uses the blocking poll and acknowledgement calls. */
public final class AccountHttp implements AutoCloseable {

  private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);

  /** How long a code request may take in all. A request timeout ends once headers arrive. */
  private static final Duration CODE_TIMEOUT = Duration.ofSeconds(15);

  private static final String CODES = "/internal/v1/codes";
  private static final int MAX_PAGE_BYTES = 64 * 1024;
  private final AccountEndpoint endpoint;
  private final Duration codeTimeout;
  private final Duration requestTimeout;
  private final Duration pollTimeout;
  private final HttpClient client =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();

  public AccountHttp(AccountEndpoint endpoint) {
    this(endpoint, CODE_TIMEOUT);
  }

  public AccountHttp(AccountEndpoint endpoint, Duration codeTimeout) {
    this(endpoint, codeTimeout, REQUEST_TIMEOUT, Duration.ofSeconds(40));
  }

  AccountHttp(
      AccountEndpoint endpoint,
      Duration codeTimeout,
      Duration requestTimeout,
      Duration pollTimeout) {
    this.endpoint = endpoint;
    this.codeTimeout = codeTimeout;
    this.requestTimeout = requestTimeout;
    this.pollTimeout = pollTimeout;
  }

  List<AccountWire.Change> poll(Optional<UUID> after) throws IOException, InterruptedException {
    var path =
        "/internal/v1/changes" + after.map(cursor -> "?wait=0&after=" + cursor).orElse("?wait=30");
    var response = await(send(request(path).timeout(pollTimeout).GET().build(), _ -> bounded()));
    if (after.isPresent() && response.statusCode() == 404) return List.of();
    requireStatus(response.statusCode(), 200);
    return AccountWire.changes(response.body());
  }

  /** An unknown or already-excluded change has no pending operation to acknowledge. */
  void acknowledge(UUID id, AccountWire.Ack ack) throws IOException, InterruptedException {
    var response =
        await(
            send(
                request("/internal/v1/changes/" + id + "/ack")
                    .timeout(requestTimeout)
                    .POST(HttpRequest.BodyPublishers.ofString(ack.json()))
                    .build(),
                HttpResponse.BodyHandlers.discarding()));
    var status = response.statusCode();
    if (status != 404 && status != 409) requireStatus(status, 204);
  }

  public CompletableFuture<Void> snapshot(UUID player, AccountWire.Snapshot snapshot) {
    var request =
        request("/internal/v1/players/" + player + "/settings")
            .timeout(requestTimeout)
            .PUT(HttpRequest.BodyPublishers.ofString(snapshot.json()))
            .build();
    return send(request, _ -> bounded())
        .thenAccept(response -> {
          if (response.statusCode() != 204) {
            throw new IllegalStateException(
                "Storm Account returned HTTP %d: %s"
                    .formatted(response.statusCode(), response.body()));
          }
        });
  }

  /**
   * Trades a signed link for a code, or for nothing when the player asks too often. No failure
   * repeats the link, the code or what the service said.
   */
  public CompletableFuture<Optional<AccountWire.Code>> code(String link) {
    var request =
        request(CODES)
            .timeout(REQUEST_TIMEOUT)
            .POST(HttpRequest.BodyPublishers.ofString(AccountWire.codeRequest(link)))
            .build();
    return client
        .sendAsync(request, _ -> bounded())
        .<Optional<AccountWire.Code>>thenApply(response -> {
          if (response.statusCode() == 429) return Optional.empty();
          requireStatus(response.statusCode(), 200);
          return Optional.of(AccountWire.code(response.body()));
        })
        .orTimeout(codeTimeout.toMillis(), TimeUnit.MILLISECONDS);
  }

  /** Cancels every code that players hold. */
  public CompletableFuture<Void> dropCodes() {
    var request = request(CODES).timeout(REQUEST_TIMEOUT).DELETE().build();
    return client
        .sendAsync(request, HttpResponse.BodyHandlers.discarding())
        .thenAccept(response -> requireStatus(response.statusCode(), 204))
        .orTimeout(codeTimeout.toMillis(), TimeUnit.MILLISECONDS);
  }

  /** The deadline includes the response body, even if the server already sent its headers. */
  private <T> CompletableFuture<HttpResponse<T>> send(
      HttpRequest request, HttpResponse.BodyHandler<T> handler) {
    var exchange = client.sendAsync(request, handler);
    var response =
        exchange
            .copy()
            .orTimeout(request.timeout().orElseThrow().toMillis(), TimeUnit.MILLISECONDS);
    var _ =
        response.whenComplete((_, failure) -> {
          if (failure != null) exchange.cancel(true);
        });
    return response;
  }

  private static <T> HttpResponse<T> await(CompletableFuture<HttpResponse<T>> response)
      throws IOException, InterruptedException {
    try {
      return response.get();
    } catch (InterruptedException failure) {
      response.cancel(true);
      throw failure;
    } catch (ExecutionException failure) {
      throw switch (failure.getCause()) {
        case IOException io -> io;
        case TimeoutException _ -> new HttpTimeoutException("Storm Account response timed out");
        case RuntimeException runtime -> throw runtime;
        case Error error -> throw error;
        case null -> new IOException(failure);
        case Throwable cause -> new IOException(cause);
      };
    }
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
