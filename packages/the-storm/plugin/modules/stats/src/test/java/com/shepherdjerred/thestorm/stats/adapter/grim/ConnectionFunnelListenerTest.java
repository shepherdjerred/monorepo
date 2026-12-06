package com.shepherdjerred.thestorm.stats.adapter.grim;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ac.grim.grimac.shaded.kyori.adventure.text.Component;
import ac.grim.grimac.shaded.packetevents.event.UserDisconnectEvent;
import ac.grim.grimac.shaded.packetevents.protocol.player.User;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import com.shepherdjerred.thestorm.stats.domain.BounceCategory;
import com.shepherdjerred.thestorm.stats.domain.ConnectionFunnel;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.slf4j.LoggerFactory;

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

  @Test
  void recordsConfigurationDropWithConfigDropCategory() {
    var funnel = new ConnectionFunnel(() -> Instant.parse("2026-12-06T00:00:00Z"));
    var service = mock(StatsService.class);
    var listener =
        new ConnectionFunnelListener(
            funnel, service, LoggerFactory.getLogger(ConnectionFunnelListenerTest.class));
    var user = mock(User.class);
    var uuid = UUID.fromString("28d6b267-768f-44b0-aa4b-d4a928f1be5e");

    funnel.onHandshake(user, 775, "mc.ts-mc.net", true);
    funnel.onLoginStart(user, "ConfigDropper", uuid);
    funnel.onLoginSuccess(user, uuid, "ConfigDropper");
    funnel.onLoginSuccessAck(user);
    funnel.onConfigServerPacket(user, "RESOURCE_PACK_SEND");

    var disconnect = mock(UserDisconnectEvent.class);
    when(disconnect.getUser()).thenReturn(user);
    listener.onUserDisconnect(disconnect);

    var captor = ArgumentCaptor.forClass(StatsService.BounceInput.class);
    verify(service).recordBounce(captor.capture());
    assertThat(captor.getValue().category()).isEqualTo(BounceCategory.CONFIG_DROP);
    assertThat(captor.getValue().playerName()).isEqualTo("ConfigDropper");
    assertThat(captor.getValue().joinAddress()).isEqualTo("mc.ts-mc.net");
  }
}
