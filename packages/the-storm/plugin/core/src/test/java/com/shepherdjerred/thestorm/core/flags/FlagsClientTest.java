package com.shepherdjerred.thestorm.core.flags;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.json.JsonMapper;

final class FlagsClientTest {
  @Test
  void renamedFlagUsesTheNewKeyOnlyWhenTheLegacyKeyIsMissing() throws Exception {
    var json = JsonMapper.builder().build();
    var status = new AtomicInteger(404);
    var body = new AtomicReference<>("{\"error\":\"FLAG_NOT_FOUND\"}");
    var requests = new ConcurrentLinkedQueue<String>();
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/v1/evaluate",
        exchange -> {
          var request = json.readTree(exchange.getRequestBody().readAllBytes());
          var key = request.path("key").asString();
          requests.add(key + ":" + request.path("context").path("world").asString());
          var legacy = key.equals("old-key");
          var response = legacy ? body.get() : "{\"enabled\":true}";
          var bytes = response.getBytes(UTF_8);
          exchange.sendResponseHeaders(legacy ? status.get() : 200, bytes.length);
          try (var stream = exchange.getResponseBody()) {
            stream.write(bytes);
          }
        });
    server.start();
    try (var client =
        FlagsClient.open("http://127.0.0.1:" + server.getAddress().getPort(), "minecraft/tsmc")) {
      var context = Map.of("world", "rwf");
      assertThat(client.evaluateCompatible("new-key", "old-key", context).join()).isTrue();
      assertThat(requests).containsExactly("old-key:rwf", "new-key:rwf");
      requests.clear();

      status.set(200);
      body.set("{\"enabled\":false}");
      assertThat(client.evaluateCompatible("new-key", "old-key", context).join()).isFalse();
      assertThat(requests).containsExactly("old-key:rwf");
      requests.clear();

      status.set(404);
      body.set("{\"error\":\"unknown deployment\"}");
      assertThatThrownBy(() -> client.evaluateCompatible("new-key", "old-key", context).join())
          .isInstanceOf(CompletionException.class)
          .hasCauseInstanceOf(IllegalStateException.class);
      assertThat(requests).containsExactly("old-key:rwf");
      requests.clear();

      status.set(503);
      body.set("{}");
      assertThatThrownBy(() -> client.evaluateCompatible("new-key", "old-key", context).join())
          .isInstanceOf(CompletionException.class)
          .hasCauseInstanceOf(FlagProviderUnavailableException.class);
      assertThat(requests).containsExactly("old-key:rwf", "old-key:rwf");
      requests.clear();

      status.set(200);
      body.set("{\"enabled\":\"bad\"}");
      assertThatThrownBy(() -> client.evaluateCompatible("new-key", "old-key", context).join())
          .isInstanceOf(CompletionException.class)
          .hasCauseInstanceOf(IllegalStateException.class);
      assertThat(requests).containsExactly("old-key:rwf");
    } finally {
      server.stop(0);
    }
  }

  @Test
  void postsCredentiallessEvaluationRequestsAndMapsResponses() throws Exception {
    var json = JsonMapper.builder().build();
    var status = new AtomicInteger(200);
    var responseBody = new AtomicReference<>("{\"enabled\":true}");
    var requestBody = new AtomicReference<String>();
    var authorization = new AtomicReference<String>();
    var headerNames = new AtomicReference<java.util.Set<String>>();
    var contentType = new AtomicReference<String>();
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/v1/evaluate",
        exchange -> {
          requestBody.set(new String(exchange.getRequestBody().readAllBytes(), UTF_8));
          authorization.set(exchange.getRequestHeaders().getFirst("Authorization"));
          headerNames.set(java.util.Set.copyOf(exchange.getRequestHeaders().keySet()));
          contentType.set(exchange.getRequestHeaders().getFirst("Content-Type"));
          var bytes = responseBody.get().getBytes(UTF_8);
          exchange.sendResponseHeaders(status.get(), bytes.length);
          try (var stream = exchange.getResponseBody()) {
            stream.write(bytes);
          }
        });
    server.start();
    try (var client =
        FlagsClient.open("http://127.0.0.1:" + server.getAddress().getPort(), "minecraft/tsmc")) {
      assertThat(client.stage()).isEqualTo("prod");
      assertThat(
              client
                  .evaluate(
                      "the-storm-staff-tools-enabled", Map.of("user", "player-1", "world", "world"))
                  .join())
          .isTrue();
      assertThat(authorization.get()).isNull();
      assertThat(headerNames.get())
          .noneMatch(name -> name.toLowerCase(java.util.Locale.ROOT).startsWith("x-"));
      assertThat(contentType.get()).isEqualTo("application/json");
      var parsed = json.readTree(requestBody.get());
      assertThat(parsed.path("deployment").asString()).isEqualTo("minecraft/tsmc");
      assertThat(parsed.path("key").asString()).isEqualTo("the-storm-staff-tools-enabled");
      assertThat(parsed.path("context").path("user").asString()).isEqualTo("player-1");
      assertThat(parsed.path("context").path("world").asString()).isEqualTo("world");

      responseBody.set("{\"enabled\":false}");
      assertThat(client.evaluate("the-storm-staff-tools-enabled", Map.of()).join()).isFalse();

      status.set(503);
      assertThatThrownBy(() -> client.evaluate("the-storm-staff-tools-enabled", Map.of()).join())
          .isInstanceOf(CompletionException.class)
          .hasCauseInstanceOf(FlagProviderUnavailableException.class)
          .hasRootCauseMessage("Flags evaluation returned HTTP 503");

      status.set(404);
      responseBody.set("{\"error\":\"FLAG_NOT_FOUND\"}");
      assertThatThrownBy(() -> client.evaluate("the-storm-staff-tools-enabled", Map.of()).join())
          .isInstanceOf(CompletionException.class)
          .hasCauseInstanceOf(IllegalStateException.class)
          .hasRootCauseMessage("Flags evaluation returned HTTP 404");
    } finally {
      server.stop(0);
    }
  }

  @Test
  void retriesOneTransientFailureAndCountsEveryFailedAttempt() throws Exception {
    var statuses = new ConcurrentLinkedQueue<Integer>();
    var requests = new AtomicInteger();
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/v1/evaluate",
        exchange -> {
          requests.incrementAndGet();
          var status = statuses.isEmpty() ? 200 : statuses.remove();
          var bytes = (status == 200 ? "{\"enabled\":true}" : "busy").getBytes(UTF_8);
          exchange.sendResponseHeaders(status, bytes.length);
          try (var stream = exchange.getResponseBody()) {
            stream.write(bytes);
          }
        });
    server.start();
    var metrics = new GameMetrics();
    var jitter = new AtomicInteger();
    try (var client =
        new FlagsClient(
            URI.create("http://127.0.0.1:" + server.getAddress().getPort()),
            "minecraft/tsmc",
            metrics,
            () -> {
              jitter.incrementAndGet();
              return 0;
            })) {
      statuses.add(503);
      assertThat(client.evaluate("key", Map.of()).join()).isTrue();
      assertThat(requests.get()).isEqualTo(2);
      assertThat(jitter.get()).isEqualTo(1);

      requests.set(0);
      statuses.add(429);
      statuses.add(502);
      assertThatThrownBy(() -> client.evaluate("key", Map.of()).join())
          .isInstanceOf(CompletionException.class)
          .hasCauseInstanceOf(FlagProviderUnavailableException.class)
          .hasRootCauseMessage("Flags evaluation returned HTTP 502");
      assertThat(requests.get()).as("one bounded retry, never more").isEqualTo(2);

      requests.set(0);
      statuses.add(404);
      assertThatThrownBy(() -> client.evaluate("key", Map.of()).join())
          .hasRootCauseMessage("Flags evaluation returned HTTP 404");
      assertThat(requests.get()).as("contract failures are not retried").isEqualTo(1);

      assertThat(FlagsClient.failures(metrics).values())
          .containsExactlyInAnyOrderEntriesOf(
              Map.of(
                  List.of("http_5xx", "first"), 1L,
                  List.of("http_429", "first"), 1L,
                  List.of("http_5xx", "retry"), 1L));
    } finally {
      server.stop(0);
    }
  }

  @Test
  void retriesARefusedConnectionOnceBeforeReportingAnOutage() throws Exception {
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    var port = server.getAddress().getPort();
    server.start();
    server.stop(0);
    var metrics = new GameMetrics();
    try (var client =
        new FlagsClient(
            URI.create("http://127.0.0.1:" + port), "minecraft/tsmc", metrics, () -> 0)) {
      assertThatThrownBy(() -> client.evaluate("key", Map.of()).join())
          .isInstanceOf(CompletionException.class)
          .hasCauseInstanceOf(FlagProviderUnavailableException.class);
      assertThat(FlagsClient.failures(metrics).values())
          .containsExactlyInAnyOrderEntriesOf(
              Map.of(List.of("io", "first"), 1L, List.of("io", "retry"), 1L));
    }
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "ftp://flags.internal",
        "http://user@flags.internal",
        "http://flags.internal?x=1",
        "http://flags.internal#frag"
      })
  void rejectsInvalidBaseUris(String uri) {
    assertThatThrownBy(() -> new FlagsClient(URI.create(uri), "minecraft/tsmc"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @ParameterizedTest
  @ValueSource(
      strings = {
        "",
        "prod",
        "/prod",
        "the-storm/",
        "the-storm/a/prod",
        "the storm/prod",
        "the-storm/staging"
      })
  void rejectsInvalidDeployments(String deployment) {
    assertThatThrownBy(() -> FlagsClient.deploymentStage(deployment))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void mapsProductionAndBetaDeploymentStages() {
    assertThat(FlagsClient.deploymentStage("minecraft/tsmc")).isEqualTo("prod");
    assertThat(FlagsClient.deploymentStage("the-storm/prod")).isEqualTo("prod");
    assertThat(FlagsClient.deploymentStage("minecraft/sandbox")).isEqualTo("beta");
    assertThat(FlagsClient.deploymentStage("the-storm/beta")).isEqualTo("beta");
  }
}
