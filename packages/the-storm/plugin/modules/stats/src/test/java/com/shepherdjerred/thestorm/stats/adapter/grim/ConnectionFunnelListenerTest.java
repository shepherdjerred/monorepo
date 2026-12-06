package com.shepherdjerred.thestorm.stats.adapter.grim;

import static org.assertj.core.api.Assertions.assertThat;

import ac.grim.grimac.shaded.kyori.adventure.text.Component;
import org.junit.jupiter.api.Test;

final class ConnectionFunnelListenerTest {

  @Test
  void extractsPlainTextAndPreservesTranslatableKeys() {
    var translatable = Component.translatable("multiplayer.disconnect.unverified_username");
    assertThat(ConnectionFunnelListener.extractReasonText(translatable))
        .isEqualTo("multiplayer.disconnect.unverified_username");

    var plain = Component.text("Connection throttled! Please wait before reconnecting.");
    assertThat(ConnectionFunnelListener.extractReasonText(plain))
        .isEqualTo("Connection throttled! Please wait before reconnecting.");

    assertThat(ConnectionFunnelListener.extractReasonText(null)).isEmpty();
  }
}
