package com.shepherdjerred.thestorm.stats.adapter.http;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.Optional;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * Serves {@code GET /metrics} in the Prometheus text format on its own port, off the main thread:
 * requests run on virtual threads and only read state the main thread already published. Enabled by
 * {@value #BIND_ENV} ({@code host:port}); unset, the server runs without an endpoint, as in local
 * sandboxes and tests where several servers share one host.
 */
public final class MetricsServer implements AutoCloseable {

  public static final String BIND_ENV = "THESTORM_METRICS_BIND";

  private final HttpServer server;
  private final ExecutorService executor;

  private MetricsServer(HttpServer server, ExecutorService executor) {
    this.server = server;
    this.executor = executor;
  }

  /** The configured bind address, or empty when {@value #BIND_ENV} is unset or blank. */
  public static Optional<InetSocketAddress> bindAddress(
      Function<String, Optional<String>> environment) {
    var raw = environment.apply(BIND_ENV).map(String::strip).filter(value -> !value.isEmpty());
    if (raw.isEmpty()) {
      return Optional.empty();
    }
    var value = raw.orElseThrow();
    var colon = value.lastIndexOf(':');
    if (colon <= 0 || colon == value.length() - 1) {
      throw new IllegalStateException(BIND_ENV + " must be host:port, got " + value);
    }
    int port;
    try {
      port = Integer.parseInt(value.substring(colon + 1));
    } catch (NumberFormatException invalid) {
      throw new IllegalStateException(BIND_ENV + " has an invalid port: " + value, invalid);
    }
    if (port < 1 || port > 65_535) {
      throw new IllegalStateException(BIND_ENV + " port must be 1..65535, got " + port);
    }
    return Optional.of(new InetSocketAddress(value.substring(0, colon), port));
  }

  /** Binds {@code address} and serves {@code body} at {@code /metrics}. */
  public static MetricsServer start(
      InetSocketAddress address, String contentType, Supplier<String> body) {
    HttpServer server;
    try {
      server = HttpServer.create(address, 0);
    } catch (IOException failure) {
      throw new UncheckedIOException("Could not bind the metrics endpoint to " + address, failure);
    }
    var executor = Executors.newVirtualThreadPerTaskExecutor();
    server.setExecutor(executor);
    server.createContext("/metrics", exchange -> respond(exchange, contentType, body));
    server.start();
    return new MetricsServer(server, executor);
  }

  /** The bound port, which differs from the requested one when that was 0. */
  public int port() {
    return server.getAddress().getPort();
  }

  private static void respond(HttpExchange exchange, String contentType, Supplier<String> body)
      throws IOException {
    try (exchange) {
      if (!"GET".equals(exchange.getRequestMethod())
          || !"/metrics".equals(exchange.getRequestURI().getPath())) {
        exchange.sendResponseHeaders(404, -1);
        return;
      }
      var bytes = body.get().getBytes(StandardCharsets.UTF_8);
      exchange.getResponseHeaders().set("Content-Type", contentType);
      exchange.sendResponseHeaders(200, bytes.length);
      exchange.getResponseBody().write(bytes);
    }
  }

  @Override
  public void close() {
    server.stop(0);
    executor.close();
  }
}
