package com.shepherdjerred.thestorm.stats.adapter.http;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** The metrics endpoint is opt-in by environment and serves only {@code GET /metrics}. */
final class MetricsServerTest {

  @Test
  void theBindAddressComesFromTheEnvironment() {
    assertThat(MetricsServer.bindAddress(name -> Optional.empty())).isEmpty();
    assertThat(MetricsServer.bindAddress(name -> Optional.of("  "))).isEmpty();
    assertThat(MetricsServer.bindAddress(name -> Optional.of("0.0.0.0:9225")))
        .hasValueSatisfying(address -> assertThat(address.getPort()).isEqualTo(9225));
    assertThatThrownBy(() -> MetricsServer.bindAddress(name -> Optional.of("9225")))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining(MetricsServer.BIND_ENV);
    assertThatThrownBy(() -> MetricsServer.bindAddress(name -> Optional.of("0.0.0.0:99999")))
        .isInstanceOf(IllegalStateException.class);
  }

  @Test
  void servesTheBodyAtMetricsAndNothingElse() throws Exception {
    try (var server =
            MetricsServer.start(
                new InetSocketAddress(InetAddress.getLoopbackAddress(), 0),
                "text/plain",
                () -> "thestorm_up 1\n");
        var client = HttpClient.newHttpClient()) {
      var base = "http://127.0.0.1:" + server.port();
      var metrics =
          client.send(
              HttpRequest.newBuilder(URI.create(base + "/metrics")).GET().build(),
              HttpResponse.BodyHandlers.ofString());
      assertThat(metrics.statusCode()).isEqualTo(200);
      assertThat(metrics.body()).isEqualTo("thestorm_up 1\n");
      assertThat(metrics.headers().firstValue("Content-Type")).contains("text/plain");

      var other =
          client.send(
              HttpRequest.newBuilder(URI.create(base + "/metrics/x")).GET().build(),
              HttpResponse.BodyHandlers.discarding());
      assertThat(other.statusCode()).isEqualTo(404);
    }
  }
}
