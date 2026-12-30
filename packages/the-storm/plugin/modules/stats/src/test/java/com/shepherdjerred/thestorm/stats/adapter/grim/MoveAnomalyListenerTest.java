package com.shepherdjerred.thestorm.stats.adapter.grim;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import ac.grim.grimac.shaded.packetevents.event.PacketReceiveEvent;
import ac.grim.grimac.shaded.packetevents.protocol.ConnectionState;
import ac.grim.grimac.shaded.packetevents.protocol.packettype.PacketType;
import ac.grim.grimac.shaded.packetevents.protocol.player.User;
import com.shepherdjerred.thestorm.stats.domain.MovePacketGuard;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.slf4j.Logger;

final class MoveAnomalyListenerTest {
  private static final UUID PLAYER = UUID.fromString("5c3a6f0e-1d2b-4c8e-9f70-0a1b2c3d4e5f");

  private final User user = newUser();
  private final List<String> evidence = new ArrayList<>();
  private final List<UUID> claims = new ArrayList<>();
  private final Logger logger = mock(Logger.class);

  @Test
  void graceDiscardsOnlyTheSecondFinitePositionUpdate() {
    var listener = listener(Optional.of(Duration.ofMillis(250)));
    listener.onPacketReceive(tickEnd(user));

    var first = position(listener, user, 1, 0);
    var second = position(listener, user, 2, 0);
    var third = position(listener, user, 3, 0);

    verifyNoInteractions(first, third);
    verify(second).setCancelled(true);
    verify(logger)
        .info(
            "join-movement-recovered uuid={} cause=duplicate_position_in_tick elapsedMs={}",
            PLAYER,
            250L);
    assertThat(claims).containsExactly(PLAYER);
    assertThat(evidence).singleElement().asString().contains("positionsThisTick=3");
  }

  @Test
  void deniedRecoveryLeavesThePacketForPaperAndRecordsTheAnomaly() {
    var listener = listener(Optional.empty());
    listener.onPacketReceive(tickEnd(user));
    position(listener, user, 1, 0);

    var second = position(listener, user, 2, 0);

    verifyNoInteractions(second);
    assertThat(claims).containsExactly(PLAYER);
    assertThat(evidence).singleElement().asString().startsWith("duplicate_position_in_tick");
  }

  @Test
  void malformedValuesDoNotConsumeGrace() {
    var listener = listener(Optional.of(Duration.ZERO));
    listener.onPacketReceive(tickEnd(user));
    position(listener, user, 1, 0);

    var nanPosition = position(listener, user, Double.NaN, 0);
    var infinitePosition = position(listener, user, Double.POSITIVE_INFINITY, 0);
    var infiniteRotation = position(listener, user, 2, Float.POSITIVE_INFINITY);

    verifyNoInteractions(nanPosition, infinitePosition, infiniteRotation);
    assertThat(claims).isEmpty();
    assertThat(evidence)
        .extracting(description -> description.split(" ", 2)[0])
        .containsExactly(
            "non_finite_position", "duplicate_position_in_tick", "non_finite_rotation");
  }

  @Test
  void aNewConnectionCannotInheritTickEndEvidenceFromAnOldConnection() {
    var listener = listener(Optional.of(Duration.ZERO));
    listener.onPacketReceive(tickEnd(user));
    position(listener, user, 1, 0);
    var rejoined = newUser();

    var first = position(listener, rejoined, 2, 0);
    var second = position(listener, rejoined, 3, 0);

    verifyNoInteractions(first, second);
    assertThat(claims).isEmpty();
    assertThat(evidence).isEmpty();
  }

  private MoveAnomalyListener listener(Optional<Duration> recovery) {
    return new MoveAnomalyListener(
        ignored -> "test",
        (ignored, description) -> evidence.add(description),
        logger,
        player -> {
          claims.add(player);
          return recovery;
        });
  }

  private static User newUser() {
    var user = mock(User.class);
    when(user.getUUID()).thenReturn(PLAYER);
    return user;
  }

  private static PacketReceiveEvent tickEnd(User user) {
    var event = mock(PacketReceiveEvent.class);
    when(event.getUser()).thenReturn(user);
    when(event.getConnectionState()).thenReturn(ConnectionState.PLAY);
    when(event.getPacketType()).thenReturn(PacketType.Play.Client.CLIENT_TICK_END);
    return event;
  }

  private static PacketReceiveEvent position(
      MoveAnomalyListener listener, User user, double x, float yaw) {
    var event = mock(PacketReceiveEvent.class);
    listener.handleMove(
        event,
        user,
        PLAYER,
        new MovePacketGuard.Move(
            "PLAYER_POSITION_AND_ROTATION", true, true, x, 64, 2, yaw, 0, false));
    return event;
  }
}
