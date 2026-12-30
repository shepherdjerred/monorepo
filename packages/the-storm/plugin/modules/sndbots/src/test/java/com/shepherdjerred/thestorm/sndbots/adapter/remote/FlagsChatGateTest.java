package com.shepherdjerred.thestorm.sndbots.adapter.remote;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.net.URI;
import java.util.concurrent.CompletionException;
import org.junit.jupiter.api.Test;

final class FlagsChatGateTest {

  @Test
  void evaluatesTheManagedFlagForTheRwfWorld() throws Exception {
    try (var server = FakeFlagsServer.start();
        var gate = new FlagsChatGate(server.baseUri(), "the-storm/beta", "rwf")) {
      assertThat(gate.enabled().join()).isTrue();
      assertThat(server.lastRequest())
          .isEqualTo(
              "{\"deployment\":\"the-storm/beta\",\"key\":\"the-storm-sndbots-chat-enabled\","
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
  void refusesAnAddressOrDeploymentItCannotTrust() {
    assertThatThrownBy(() -> new FlagsChatGate(URI.create("ftp://flags"), "minecraft/tsmc", "rwf"))
        .hasMessageContaining("HTTP");
    assertThatThrownBy(
            () -> new FlagsChatGate(URI.create("http://user@flags"), "minecraft/tsmc", "rwf"))
        .hasMessageContaining("uncredentialed");
    assertThatThrownBy(() -> new FlagsChatGate(URI.create("http://flags"), "staging", "rwf"))
        .hasMessageContaining("deployment");
    assertThatThrownBy(
            () -> new FlagsChatGate(URI.create("http://flags"), "the-storm/staging", "rwf"))
        .hasMessageContaining("deployment");
  }
}
