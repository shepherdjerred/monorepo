package com.shepherdjerred.thestorm.core.flags;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.expansion.FlagProviderUnavailableException;
import com.sun.net.httpserver.HttpServer;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

final class FlagSnapshotsTest {
  private static final String BODY =
      """
      {"deployment":"minecraft/tsmc","revision":7,"flags":[
        {"type":"boolean","key":"on","default":true,"rollouts":[]},
        {"type":"variant","key":"mode","value":"fast"}]}
      """;

  private final AtomicInteger status = new AtomicInteger(200);
  private final AtomicInteger unchanged = new AtomicInteger();
  private HttpServer server;
  private FlagSnapshots flags;

  @BeforeEach
  void setUp() throws Exception {
    server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
    server.createContext(
        "/v1/deployments/minecraft/tsmc/snapshot",
        exchange -> {
          if (status.get() == 200
              && "\"7\"".equals(exchange.getRequestHeaders().getFirst("If-None-Match"))) {
            unchanged.incrementAndGet();
            exchange.sendResponseHeaders(304, -1);
            exchange.close();
            return;
          }
          var bytes = BODY.getBytes(UTF_8);
          exchange.getResponseHeaders().set("ETag", "\"7\"");
          exchange.sendResponseHeaders(status.get(), bytes.length);
          try (var stream = exchange.getResponseBody()) {
            stream.write(bytes);
          }
        });
    server.start();
    flags =
        new FlagSnapshots(
            URI.create("http://127.0.0.1:" + server.getAddress().getPort()), "minecraft/tsmc");
  }

  @AfterEach
  void tearDown() {
    flags.close();
    server.stop(0);
  }

  @Test
  void readsVariantValuesAndReusesAnUnchangedSnapshot() {
    assertThat(flags.variant("mode").join()).contains("fast");
    assertThat(flags.variant("mode").join()).contains("fast");
    assertThat(unchanged).hasValue(1);
  }

  @Test
  void hasNoValueForBooleanOrUnknownFlags() {
    assertThat(flags.variant("on").join()).isEmpty();
    assertThat(flags.variant("missing").join()).isEmpty();
  }

  @Test
  void tellsAnOutageFromABrokenAnswer() {
    status.set(503);
    assertThatThrownBy(() -> flags.variant("mode").join())
        .hasCauseInstanceOf(FlagProviderUnavailableException.class);
    status.set(404);
    assertThatThrownBy(() -> flags.variant("mode").join())
        .hasCauseInstanceOf(IllegalStateException.class);
  }
}
