package com.shepherdjerred.thestorm.settings.adapter.http;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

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

  @Test
  void aCodeIsReadAndNeverPrinted() throws Exception {
    var paths = new ArrayList<String>();
    var server = server(paths, 200, "{\"version\":1,\"code\":\"H7K-3QX-9WM\",\"expiresAt\":300}");
    try (var http = client(server)) {
      var code = http.code("made-up-link").get(10, TimeUnit.SECONDS).orElseThrow();
      assertThat(code.text()).isEqualTo("H7K-3QX-9WM");
      assertThat(code.toString()).doesNotContain("H7K");
    } finally {
      server.stop(0);
    }
    assertThat(paths).containsExactly("/internal/v1/codes");
  }

  @Test
  void noFailureRepeatsALinkOrACode() throws Exception {
    for (var status : List.of(200, 400, 409, 503)) {
      var server = server(new ArrayList<>(), status, "{\"code\": H7K-3QX-9WM made-up-link");
      try (var http = client(server)) {
        var asked = http.code("made-up-link");
        assertThatThrownBy(() -> asked.get(10, TimeUnit.SECONDS))
            .satisfies(failure -> {
              for (Throwable at = failure; at != null; at = at.getCause()) {
                assertThat(at.toString()).doesNotContain("H7K", "made-up-link");
              }
            });
      } finally {
        server.stop(0);
      }
    }
  }

  @Test
  void askingTooOftenGivesNoCode() throws Exception {
    var server = server(new ArrayList<>(), 429, "{}");
    try (var http = client(server)) {
      assertThat(http.code("made-up-link").get(10, TimeUnit.SECONDS)).isEmpty();
    } finally {
      server.stop(0);
    }
  }

  @Test
  void droppingCodesReportsARefusal() throws Exception {
    var accepting = server(new ArrayList<>(), 204, "");
    try (var http = client(accepting)) {
      assertThat(http.dropCodes()).succeedsWithin(10, TimeUnit.SECONDS);
    } finally {
      accepting.stop(0);
    }
    var refusing = server(new ArrayList<>(), 500, "{}");
    try (var http = client(refusing)) {
      assertThat(http.dropCodes()).failsWithin(10, TimeUnit.SECONDS);
    } finally {
      refusing.stop(0);
    }
  }

  @Test
  @Timeout(15)
  void pollingAndAcknowledgingTimeOutAfterHeaders() throws Exception {
    try (var stalled = new StalledReply();
        var http = stalled.client()) {
      assertThatThrownBy(() -> http.poll(Optional.empty()))
          .isInstanceOf(HttpTimeoutException.class);
      assertThatThrownBy(() -> http.acknowledge(BEDROCK, new AccountWire.Rejected("fixture")))
          .isInstanceOf(HttpTimeoutException.class);
      assertThat(stalled.started.get()).isEqualTo(2);
    }
  }

  @Test
  @Timeout(15)
  void snapshotCompletesExceptionallyWhenItsResponseStallsAfterHeaders() throws Exception {
    try (var stalled = new StalledReply();
        var http = stalled.client()) {
      assertThatThrownBy(() -> http.snapshot(BEDROCK, SNAPSHOT).get(5, TimeUnit.SECONDS))
          .hasRootCauseInstanceOf(TimeoutException.class);
      assertThat(stalled.started.get()).isEqualTo(1);
    }
  }

  private static final class StalledReply implements AutoCloseable {
    private final ExecutorService requests = Executors.newVirtualThreadPerTaskExecutor();
    private final CountDownLatch release = new CountDownLatch(1);
    private final AtomicInteger started = new AtomicInteger();
    private final HttpServer server;

    private StalledReply() throws IOException {
      server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
      server.setExecutor(requests);
      server.createContext(
          "/",
          exchange -> {
            try (exchange) {
              exchange.getRequestBody().readAllBytes();
              exchange.sendResponseHeaders(200, 10);
              exchange.getResponseBody().write('{');
              exchange.getResponseBody().flush();
              started.incrementAndGet();
              release.await();
            } catch (InterruptedException failure) {
              Thread.currentThread().interrupt();
            }
          });
      server.start();
    }

    private AccountHttp client() {
      var origin = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
      var endpoint = new AccountEndpoint(origin, origin, new byte[32], "synthetic");
      var budget = Duration.ofSeconds(1);
      return new AccountHttp(endpoint, Duration.ofSeconds(15), budget, budget);
    }

    @Override
    public void close() {
      release.countDown();
      server.stop(0);
      requests.close();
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
