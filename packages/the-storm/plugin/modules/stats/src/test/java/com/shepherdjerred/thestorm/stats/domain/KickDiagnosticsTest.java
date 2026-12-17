package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.stats.domain.MovePacketGuard.Kind;
import com.shepherdjerred.thestorm.stats.domain.MovePacketGuard.Move;
import java.time.Instant;
import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class KickDiagnosticsTest {

  private static final Instant NOW = Instant.parse("2026-12-13T22:15:00Z");

  private static Move position(double x, double y, double z) {
    return new Move("position", true, false, x, y, z, 0f, 0f, true);
  }

  private static Move rotation(float yaw, float pitch) {
    return new Move("rotation", false, true, 0, 0, 0, yaw, pitch, false);
  }

  @Test
  void quitEndReasonSeparatesTimeoutsFromOtherKicks() {
    assertThat(EndReason.ofQuit("TIMEOUT", "KICKED")).isEqualTo(EndReason.TIMEOUT);
    assertThat(EndReason.ofQuit("INVALID_PLAYER_MOVEMENT", "KICKED")).isEqualTo(EndReason.KICK);
    assertThat(EndReason.ofQuit(null, "DISCONNECTED")).isEqualTo(EndReason.DISCONNECT);
    assertThat(EndReason.ofQuit(null, "KICKED")).isEqualTo(EndReason.KICK);
    assertThat(EndReason.ofQuit(null, "TIMED_OUT")).isEqualTo(EndReason.TIMEOUT);
    assertThat(EndReason.ofQuit(null, "ERRONEOUS_STATE")).isEqualTo(EndReason.ERRONEOUS_STATE);
    assertThatThrownBy(() -> EndReason.ofQuit(null, "SOMETHING_NEW"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void nanPositionsAndNonFiniteRotationsBreakTheValueRule() {
    var guard = new MovePacketGuard();
    assertThat(guard.onMove(position(Double.NaN, 64, 0)))
        .get()
        .extracting(MovePacketGuard.Anomaly::kind)
        .isEqualTo(Kind.NON_FINITE_POSITION);
    // The server only rejects NaN positions; huge ones are clamped instead.
    assertThat(guard.onMove(position(Double.POSITIVE_INFINITY, 64, 0))).isEmpty();
    var rotated = guard.onMove(rotation(Float.POSITIVE_INFINITY, 0f));
    assertThat(rotated)
        .get()
        .extracting(MovePacketGuard.Anomaly::kind)
        .isEqualTo(Kind.NON_FINITE_ROTATION);
    assertThat(rotated.orElseThrow().describe())
        .isEqualTo("non_finite_rotation packet=rotation rot=Infinity,0.000 onGround=false");
  }

  @Test
  void aSecondPositionBeforeTickEndBreaksThePerTickRule() {
    var guard = new MovePacketGuard();
    // Before any tick-end packet the client is not held to the per-tick rule.
    assertThat(guard.onMove(position(1, 64, 1))).isEmpty();
    assertThat(guard.onMove(position(1, 64, 1))).isEmpty();
    guard.onTickEnd();
    assertThat(guard.onMove(position(1, 64, 1))).isEmpty();
    assertThat(guard.onMove(rotation(10f, 5f))).isEmpty();
    var duplicate = guard.onMove(position(1.25, 64, 1));
    assertThat(duplicate.orElseThrow().describe())
        .isEqualTo(
            "duplicate_position_in_tick packet=position pos=1.250,64.000,1.000 onGround=true"
                + " positionsThisTick=2");
    guard.onTickEnd();
    assertThat(guard.onMove(position(2, 64, 2))).isEmpty();
  }

  @Test
  void vehicleMovesOnlyCheckValues() {
    var guard = new MovePacketGuard();
    var vehicle = new Move("vehicle_move", true, true, 0, Double.NaN, 0, 0f, 0f, false);
    assertThat(guard.onVehicleMove(vehicle))
        .get()
        .extracting(MovePacketGuard.Anomaly::kind)
        .isEqualTo(Kind.NON_FINITE_VEHICLE);
    assertThat(guard.onVehicleMove(new Move("vehicle_move", true, true, 0, 64, 0, 0f, 0f, false)))
        .isEmpty();
  }

  @Test
  void evidenceSummarizesRecentMarksWithTheirAge() {
    var evidence =
        KickEvidence.EMPTY
            .withChannels(List.of("voicechat:state", "voicechat:secret", "fabric:registry/sync"))
            .withTeleport(NOW.minusMillis(1200), "PLUGIN world 0 64 0 -> map2 5 70 9")
            .withAttack(NOW.minusMillis(40), "COW cancelled")
            .withMoveAnomaly(NOW.minusMillis(30), "duplicate_position_in_tick packet=position");
    assertThat(evidence.teleportSummary(NOW))
        .isEqualTo("PLUGIN world 0 64 0 -> map2 5 70 9 1200ms ago");
    assertThat(evidence.summary(NOW))
        .isEqualTo(
            "move=duplicate_position_in_tick packet=position 30ms ago; attack=COW cancelled 40ms"
                + " ago; channels=fabric,voicechat");
    assertThat(KickEvidence.EMPTY.summary(NOW)).isNull();
    assertThat(KickEvidence.EMPTY.teleportSummary(NOW)).isNull();
  }

  @Test
  void channelNamespacesAreCleanAndBounded() {
    assertThat(KickEvidence.channelNamespaces(List.of("Bad Name:x", "§cevil:y", "ok:z")))
        .isEqualTo("ok");
    assertThat(KickEvidence.channelNamespaces(List.of())).isNull();
    var many = IntStream.range(0, 30).mapToObj(i -> String.format("mod%02d:main", i)).toList();
    var bounded = KickEvidence.channelNamespaces(many);
    assertThat(bounded).startsWith("mod00,mod01").endsWith("mod23,...");
  }

  @Test
  void evidenceSummaryNeverExceedsItsBound() {
    var evidence = KickEvidence.EMPTY.withDamage(NOW, "x".repeat(1000));
    assertThat(evidence.summary(NOW)).hasSize(KickEvidence.MAX_SUMMARY_LENGTH).endsWith("...");
  }
}
