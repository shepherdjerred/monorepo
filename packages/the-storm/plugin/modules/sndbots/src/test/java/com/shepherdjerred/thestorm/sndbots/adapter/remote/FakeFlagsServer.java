package com.shepherdjerred.thestorm.sndbots.adapter.remote;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

final class FakeFlagsServer implements AutoCloseable {

  private final HttpServer server;
  private final AtomicInteger status = new AtomicInteger(200);
  private final AtomicReference<String> response = new AtomicReference<>("{\"enabled\":true}");
  private final AtomicReference<String> lastRequest = new AtomicReference<>();
  private final AtomicReference<String> lastAuthorization = new AtomicReference<>();

  private FakeFlagsServer(HttpServer server) {
    this.server = server;
  }

  static FakeFlagsServer start() throws IOException {
    var server =
        HttpServer.create(
            new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), 0), 0);
    var fake = new FakeFlagsServer(server);
    server.createContext(
        "/v1/evaluate",
        exchange -> {
          fake.lastRequest.set(new String(exchange.getRequestBody().readAllBytes(), UTF_8));
          fake.lastAuthorization.set(exchange.getRequestHeaders().getFirst("Authorization"));
          var bytes = fake.response.get().getBytes(UTF_8);
          exchange.sendResponseHeaders(fake.status.get(), bytes.length);
          try (var body = exchange.getResponseBody()) {
            body.write(bytes);
          }
        });
    server.start();
    return fake;
  }

  URI baseUri() {
    return URI.create("http://127.0.0.1:" + server.getAddress().getPort());
  }

  void setStatus(int code) {
    status.set(code);
  }

  void setResponse(String body) {
    response.set(body);
  }

  void setReply(int code, String body) {
    status.set(code);
    response.set(body);
  }

  String lastRequest() {
    return lastRequest.get();
  }

  String lastAuthorization() {
    return lastAuthorization.get();
  }

  void stop() {
    server.stop(0);
  }

  @Override
  public void close() {
    stop();
  }
}
