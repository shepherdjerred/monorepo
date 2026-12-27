package com.shepherdjerred.thestorm.voice.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class VoiceSessionTrackerTest {

  private static final Instant T0 = Instant.parse("2026-12-26T20:00:00Z");

  @Test
  void tracksConnectedDurationSpeakingBurstsAndGroupUsage() {
    var tracker = new VoiceSessionTracker();
    var player = UUID.randomUUID();

    assertThat(tracker.onConnected(player, T0)).isTrue();
    assertThat(tracker.onConnected(player, T0.plusSeconds(1))).isFalse();
    assertThat(tracker.connectedCount()).isEqualTo(1);

    // First speech burst: 200ms base + 1500ms continuous speech = 1700ms
    assertThat(tracker.onSpoke(player, T0.plusSeconds(5))).isTrue();
    assertThat(tracker.onSpoke(player, T0.plusMillis(6_500))).isFalse();
    // Silence > 2s starts a second burst: +200ms + 500ms = 2400ms total -> 2s
    assertThat(tracker.onSpoke(player, T0.plusSeconds(20))).isFalse();
    assertThat(tracker.onSpoke(player, T0.plusMillis(20_500))).isFalse();

    tracker.onGroupUsed(player);

    var summary = tracker.onDisconnected(player, T0.plusSeconds(120)).orElseThrow();
    assertThat(summary).isEqualTo(new VoiceSessionTracker.SessionSummary(120L, true, 2L, true));
    assertThat(tracker.connectedCount()).isZero();
    assertThat(tracker.onDisconnected(player, T0.plusSeconds(130))).isEmpty();
  }

  @Test
  void listenerOnlySessionReportsSpokeFalseAndZeroSpeakingSeconds() {
    var tracker = new VoiceSessionTracker();
    var player = UUID.randomUUID();

    tracker.onConnected(player, T0);
    var closed = tracker.closeAll(T0.plusSeconds(45));

    assertThat(closed)
        .containsEntry(player, new VoiceSessionTracker.SessionSummary(45L, false, 0L, false));
    assertThat(tracker.connectedCount()).isZero();
  }
}
