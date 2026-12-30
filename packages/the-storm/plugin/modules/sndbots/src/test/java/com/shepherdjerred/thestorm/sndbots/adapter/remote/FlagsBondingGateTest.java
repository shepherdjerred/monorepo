package com.shepherdjerred.thestorm.sndbots.adapter.remote;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.URI;
import java.util.concurrent.CompletionException;
import org.junit.jupiter.api.Test;

final class FlagsBondingGateTest {

  @Test
  void evaluatesTheManagedFlagForTheRwfWorld() throws Exception {
    try (var server = FakeFlagsServer.start();
        var gate = new FlagsBondingGate(server.baseUri(), "the-storm/beta", "rwf")) {
      assertThat(gate.enabled().join()).isTrue();
      assertThat(server.lastRequest())
          .isEqualTo(
              "{\"deployment\":\"the-storm/beta\",\"key\":\"the-storm-sndbots-bonding-enabled\","
                  + "\"context\":{\"world\":\"rwf\"}}");
      assertThat(server.lastAuthorization()).isNull();

      server.setResponse("{\"enabled\":false}");
      assertThat(gate.enabled().join()).isFalse();

      server.setResponse("{\"enabled\":\"true\"}");
      assertThatThrownBy(() -> gate.enabled().join())
          .isInstanceOf(CompletionException.class)
          .hasCauseInstanceOf(IllegalStateException.class);

      server.setReply(503, "{\"enabled\":true}");
      assertThatThrownBy(() -> gate.enabled().join())
          .isInstanceOf(CompletionException.class)
          .hasRootCauseInstanceOf(IllegalStateException.class);
    }
  }

  @Test
  void prodOutageUsesDefaultTrueAndRetainsExplicitFalse() throws Exception {
    try (var server = FakeFlagsServer.start();
        var gate = new FlagsBondingGate(server.baseUri(), "minecraft/tsmc", "rwf")) {
      server.setReply(503, "unavailable");
      assertThat(gate.enabled().join()).isTrue();

      server.setReply(200, "{\"enabled\":false}");
      assertThat(gate.enabled().join()).isFalse();

      server.setReply(503, "unavailable");
      assertThat(gate.enabled().join()).isFalse();

      server.setReply(404, "missing");
      assertThatThrownBy(() -> gate.enabled().join())
          .isInstanceOf(CompletionException.class)
          .hasRootCauseMessage("Flags evaluation returned HTTP 404");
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
}
