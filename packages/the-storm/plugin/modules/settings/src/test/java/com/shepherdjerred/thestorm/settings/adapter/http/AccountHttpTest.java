package com.shepherdjerred.thestorm.settings.adapter.http;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

final class AccountHttpTest {

  private static final UUID BEDROCK = UUID.fromString("00000000-0000-0000-0009-01f64f65c7c3");
  private static final AccountWire.Snapshot SNAPSHOT =
      new AccountWire.Snapshot(".BedrockPlayer", Map.of());

  @Test
  void aRefusedSnapshotReportsTheReasonTheServiceGave() throws Exception {
    var paths = new ArrayList<String>();
    var refusal = "{\"error\":\"invalid_snapshot\",\"reason\":\"unknown setting chat.missing\"}";
    var server = server(paths, 400, refusal);
    try (var http = client(server)) {
      var sent = http.snapshot(BEDROCK, SNAPSHOT);
      assertThatThrownBy(() -> sent.get(10, TimeUnit.SECONDS))
          .hasRootCauseInstanceOf(IllegalStateException.class)
          .hasRootCauseMessage("Storm Account returned HTTP 400: %s", refusal);
    } finally {
      server.stop(0);
    }
    assertThat(paths).containsExactly("/internal/v1/players/" + BEDROCK + "/settings");
  }

  @Test
  void anAcceptedSnapshotCompletes() throws Exception {
    var server = server(new ArrayList<>(), 204, "");
    try (var http = client(server)) {
      assertThat(http.snapshot(BEDROCK, SNAPSHOT)).succeedsWithin(10, TimeUnit.SECONDS);
    } finally {
      server.stop(0);
    }
  }

  private static AccountHttp client(HttpServer server) {
    var origin = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
    return new AccountHttp(new AccountEndpoint(origin, origin, new byte[32], "synthetic"));
  }

  private static HttpServer server(List<String> paths, int status, String body) throws IOException {
    var server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/",
        exchange -> {
          try (exchange) {
            paths.add(exchange.getRequestURI().getPath());
            exchange.getRequestBody().readAllBytes();
            var bytes = body.getBytes(UTF_8);
            exchange.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
            exchange.getResponseBody().write(bytes);
          }
        });
    server.start();
    return server;
  }
}
