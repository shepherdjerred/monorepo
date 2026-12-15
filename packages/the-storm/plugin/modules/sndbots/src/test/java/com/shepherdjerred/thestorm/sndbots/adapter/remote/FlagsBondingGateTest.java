package com.shepherdjerred.thestorm.sndbots.adapter.remote;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.util.concurrent.CompletionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

final class FlagsBondingGateTest {

  private record ServerState(
      AtomicInteger status,
      AtomicReference<String> response,
      AtomicBoolean legacyMissing,
      AtomicReference<String> request,
      AtomicReference<String> authorization) {}

  @Test
  void evaluatesTheManagedFlagForTheRwfWorld() throws Exception {
    var response = new AtomicReference<>("{\"enabled\":true}");
    var status = new AtomicInteger(200);
    var legacyMissing = new AtomicBoolean(false);
    var request = new AtomicReference<String>();
    var authorization = new AtomicReference<String>();
    var server =
        startServer(new ServerState(status, response, legacyMissing, request, authorization));
    try (var gate =
        new FlagsBondingGate(
            URI.create("http://127.0.0.1:" + server.getAddress().getPort()),
            "the-storm/beta",
            "rwf")) {
      assertThat(gate.enabled().join()).isTrue();
      assertThat(request.get())
          .isEqualTo(
              "{\"deployment\":\"the-storm/beta\",\"key\":\"the-storm-rwfbots-bonding-enabled\","
                  + "\"context\":{\"world\":\"rwf\"}}");

      legacyMissing.set(true);
      assertThat(gate.enabled().join()).isTrue();
      assertThat(request.get())
          .isEqualTo(
              "{\"deployment\":\"the-storm/beta\",\"key\":\"the-storm-sndbots-bonding-enabled\","
                  + "\"context\":{\"world\":\"rwf\"}}");
      assertThat(authorization.get()).isNull();

      response.set("{\"enabled\":false}");
      assertThat(gate.enabled().join()).isFalse();

      response.set("{\"enabled\":\"true\"}");
      assertThatThrownBy(() -> gate.enabled().join())
          .isInstanceOf(CompletionException.class)
          .hasCauseInstanceOf(IllegalStateException.class);

      response.set("{\"enabled\":true}");
      status.set(503);
      assertThatThrownBy(() -> gate.enabled().join())
          .isInstanceOf(CompletionException.class)
          .hasRootCauseInstanceOf(IllegalStateException.class);
    } finally {
      server.stop(0);
    }
  }

  @Test
  void prodOutageUsesDefaultTrueAndRetainsExplicitFalse() throws Exception {
    var response = new AtomicReference<>("unavailable");
    var status = new AtomicInteger(503);
    var server =
        startServer(
            new ServerState(
                status,
                response,
                new AtomicBoolean(false),
                new AtomicReference<>(),
                new AtomicReference<>()));
    try (var gate =
        new FlagsBondingGate(
            URI.create("http://127.0.0.1:" + server.getAddress().getPort()),
            "minecraft/tsmc",
            "rwf")) {
      assertThat(gate.enabled().join()).isTrue();

      status.set(200);
      response.set("{\"enabled\":false}");
      assertThat(gate.enabled().join()).isFalse();

      status.set(503);
      response.set("unavailable");
      assertThat(gate.enabled().join()).isFalse();

      status.set(404);
      response.set("missing");
      assertThatThrownBy(() -> gate.enabled().join())
          .isInstanceOf(CompletionException.class)
          .hasRootCauseMessage("Flags evaluation returned HTTP 404");
    } finally {
      server.stop(0);
    }
  }

  @Test
  void refusesAnAddressOrDeploymentItCannotTrust() {
    assertThatThrownBy(
            () -> new FlagsBondingGate(URI.create("ftp://flags"), "minecraft/tsmc", "rwf"))
        .hasMessageContaining("HTTP");
    assertThatThrownBy(
            () -> new FlagsBondingGate(URI.create("http://user@flags"), "minecraft/tsmc", "rwf"))
        .hasMessageContaining("uncredentialed");
    assertThatThrownBy(() -> new FlagsBondingGate(URI.create("http://flags"), "staging", "rwf"))
        .hasMessageContaining("deployment");
    assertThatThrownBy(
            () -> new FlagsBondingGate(URI.create("http://flags"), "the-storm/staging", "rwf"))
        .hasMessageContaining("deployment");
  }

  private static HttpServer startServer(ServerState state) throws IOException {
    var server =
        HttpServer.create(
            new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), 0), 0);
    server.createContext(
        "/v1/evaluate",
        exchange -> {
          var bodyText = new String(exchange.getRequestBody().readAllBytes(), UTF_8);
          state.request().set(bodyText);
          state.authorization().set(exchange.getRequestHeaders().getFirst("Authorization"));
          var code =
              state.legacyMissing().get() && bodyText.contains("the-storm-rwfbots-")
                  ? 404
                  : state.status().get();
          var reply =
              state.legacyMissing().get() && bodyText.contains("the-storm-rwfbots-")
                  ? "{\"error\":\"FLAG_NOT_FOUND\"}"
                  : state.response().get();
          var bytes = reply.getBytes(UTF_8);
          exchange.sendResponseHeaders(code, bytes.length);
          try (var body = exchange.getResponseBody()) {
            body.write(bytes);
          }
        });
    server.start();
    return server;
  }
}
