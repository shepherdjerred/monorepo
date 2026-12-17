package com.shepherdjerred.thestorm.core.flags;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/**
 * Shared credentialless HTTP client for {@code POST /v1/evaluate}. A transport failure, HTTP 429 or
 * 5xx is retried once after a short jittered delay before it surfaces as {@link
 * FlagProviderUnavailableException}; every failed attempt is counted.
 */
public final class FlagsClient implements AutoCloseable {
  /**
   * Failed evaluation attempts by {@code reason} and {@code attempt} ({@code first}/{@code retry}).
   */
  public static final String FAILURES = "thestorm_flags_evaluation_failures_total";

  private static final JsonMapper JSON = JsonMapper.builder().build();
  private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(2);
  private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(3);
  private static final long RETRY_DELAY_MILLIS = 150;
  private static final long RETRY_JITTER_MILLIS = 250;

  private final HttpClient client;
  private final URI endpoint;
  private final String deployment;
  private final String stage;
  private final GameMetrics.Counter failures;
  private final LongSupplier retryJitterMillis;

  public FlagsClient(URI base, String deployment) {
    this(base, deployment, new GameMetrics());
  }

  public FlagsClient(URI base, String deployment, GameMetrics metrics) {
    this(
        base,
        deployment,
        metrics,
        () -> ThreadLocalRandom.current().nextLong(RETRY_JITTER_MILLIS + 1));
  }

  FlagsClient(URI base, String deployment, GameMetrics metrics, LongSupplier retryJitterMillis) {
    this.endpoint = validateBase(base).resolve("/v1/evaluate");
    this.deployment = validateDeployment(deployment);
    this.stage = deploymentStage(this.deployment);
    this.failures = failures(metrics);
    this.retryJitterMillis = retryJitterMillis;
    this.client = HttpClient.newBuilder().connectTimeout(CONNECT_TIMEOUT).build();
  }

  public static FlagsClient open(String url, String deployment) {
    return new FlagsClient(URI.create(url), deployment);
  }

  public static FlagsClient open(String url, String deployment, GameMetrics metrics) {
    return new FlagsClient(URI.create(url), deployment, metrics);
  }

  /** The failure counter, registered in {@code metrics} on first use. */
  public static GameMetrics.Counter failures(GameMetrics metrics) {
    return metrics.counter(
        FAILURES,
        "Failed Flags evaluation attempts by reason and attempt (first or retry).",
        List.of("reason", "attempt"));
  }

  public static URI validateBase(URI base) {
    if (!"http".equals(base.getScheme()) && !"https".equals(base.getScheme())) {
      throw new IllegalArgumentException("Flags URL must use HTTP or HTTPS");
    }
    if (base.getHost() == null
        || base.getUserInfo() != null
        || base.getQuery() != null
        || base.getFragment() != null) {
      throw new IllegalArgumentException(
          "Flags URL must be an uncredentialed server address without query or fragment");
    }
    return base;
  }

  public static String validateDeployment(String deployment) {
    var slash = deployment.indexOf('/');
    if (slash <= 0 || slash != deployment.lastIndexOf('/') || slash == deployment.length() - 1) {
      throw new IllegalArgumentException("Invalid flags deployment: " + deployment);
    }
    var catalog = deployment.substring(0, slash);
    var stageName = deployment.substring(slash + 1);
    if (catalog.isBlank()
        || stageName.isBlank()
        || catalog.chars().anyMatch(Character::isWhitespace)
        || stageName.chars().anyMatch(Character::isWhitespace)) {
      throw new IllegalArgumentException("Invalid flags deployment: " + deployment);
    }
    return deployment;
  }

  public static String deploymentStage(String deployment) {
    validateDeployment(deployment);
    if ("minecraft/tsmc".equals(deployment) || deployment.endsWith("/prod")) {
      return "prod";
    }
    if ("minecraft/sandbox".equals(deployment) || deployment.endsWith("/beta")) {
      return "beta";
    }
    throw new IllegalArgumentException("Unknown flags deployment stage: " + deployment);
  }

  public String deployment() {
    return deployment;
  }

  public String stage() {
    return stage;
  }

  public CompletableFuture<Boolean> evaluate(String key, Map<String, String> context) {
    if (key.isBlank()) {
      throw new IllegalArgumentException("Flag key must not be blank");
    }
    var payload = new LinkedHashMap<String, Object>(3);
    payload.put("deployment", deployment);
    payload.put("key", key);
    payload.put("context", Map.copyOf(context));
    var body = JSON.writeValueAsString(payload);
    var request =
        HttpRequest.newBuilder(endpoint)
            .timeout(REQUEST_TIMEOUT)
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build();
    return attempt(request, "first")
        .exceptionallyCompose(failure -> {
          var cause = FlagProviderUnavailableException.unwrap(failure);
          if (!(cause instanceof FlagProviderUnavailableException))
            return CompletableFuture.failedFuture(cause);
          var delay = RETRY_DELAY_MILLIS + retryJitterMillis.getAsLong();
          return CompletableFuture.runAsync(
                  () -> {}, CompletableFuture.delayedExecutor(delay, TimeUnit.MILLISECONDS))
              .thenCompose(ignored -> attempt(request, "retry"));
        });
  }

  private CompletableFuture<Boolean> attempt(HttpRequest request, String attempt) {
    return client
        .sendAsync(request, HttpResponse.BodyHandlers.ofString())
        .handle((response, failure) -> {
          if (failure != null) {
            var cause = FlagProviderUnavailableException.unwrap(failure);
            if (!(cause instanceof IOException)) throw new CompletionException(cause);
            countFailure(cause instanceof HttpTimeoutException ? "timeout" : "io", attempt);
            throw new FlagProviderUnavailableException(cause);
          }
          var status = response.statusCode();
          if (status == 429) countFailure("http_429", attempt);
          else if (status >= 500 && status < 600) countFailure("http_5xx", attempt);
          return parseResponse(response);
        });
  }

  private void countFailure(String reason, String attempt) {
    failures.increment(reason, attempt);
  }

  /** Preserve existing targeting until the old key has been explicitly retired. */
  public CompletableFuture<Boolean> evaluateCompatible(
      String key, String legacyKey, Map<String, String> context) {
    return evaluate(legacyKey, context)
        .exceptionallyCompose(failure -> {
          var cause = FlagProviderUnavailableException.unwrap(failure);
          if (cause instanceof FlagNotFoundException) return evaluate(key, context);
          return CompletableFuture.failedFuture(cause);
        });
  }

  private static final class FlagNotFoundException extends IllegalStateException {
    @java.io.Serial private static final long serialVersionUID = 1L;

    private FlagNotFoundException() {
      super("Flags evaluation returned HTTP 404");
    }
  }

  private static boolean parseResponse(HttpResponse<String> response) {
    var status = response.statusCode();
    if (status == 429 || (status >= 500 && status < 600)) {
      throw new FlagProviderUnavailableException(
          new IllegalStateException("Flags evaluation returned HTTP " + status));
    }
    if (status == 404 && isFlagNotFound(response.body())) {
      throw new FlagNotFoundException();
    }
    if (status != 200) {
      throw new IllegalStateException("Flags evaluation returned HTTP " + status);
    }
    return readEnabled(response.body());
  }

  private static boolean isFlagNotFound(String bodyText) {
    try {
      var body = JSON.readTree(bodyText);
      var error = body == null ? null : body.get("error");
      return error != null && error.isString() && "FLAG_NOT_FOUND".equals(error.asString());
    } catch (JacksonException ignored) {
      return false;
    }
  }

  private static boolean readEnabled(String bodyText) {
    try {
      var enabled = JSON.readTree(bodyText).get("enabled");
      if (enabled == null || !enabled.isBoolean()) {
        throw new IllegalStateException("Flags evaluation response lacks boolean enabled");
      }
      return enabled.booleanValue();
    } catch (JacksonException e) {
      throw new IllegalStateException("Flags evaluation response lacks boolean enabled", e);
    }
  }

  @Override
  public void close() {
    client.shutdownNow();
  }
}
