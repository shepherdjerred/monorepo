package com.shepherdjerred.thestorm.spells.domain.lasting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class VolleysTest {

  private static final Instant NOW = Instant.parse("2026-09-25T12:00:00Z");
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final Duration SECOND = Duration.ofSeconds(1);
  private static final Volleys.Plan HAIL = new Volleys.Plan(SECOND, 3, SECOND);

  private final Volleys<String> volleys = new Volleys<>();

  @Test
  void wavesLandAfterTheTelegraphThenOnSchedule() {
    volleys.launch(new Volleys.Volley<>(ALICE, "hailstorm", HAIL, NOW, "hail"));

    assertThat(volleys.due(NOW)).isEmpty();
    assertThat(volleys.telegraphed()).hasSize(1);
    var first = volleys.due(NOW.plusSeconds(1));
    assertThat(first).extracting(Volleys.Landing::wave).containsExactly(0);
    assertThat(volleys.telegraphed()).isEmpty();
    assertThat(volleys.due(NOW.plusMillis(1500))).isEmpty();
    assertThat(volleys.due(NOW.plusSeconds(2)))
        .extracting(Volleys.Landing::wave)
        .containsExactly(1);
    var last = volleys.due(NOW.plusSeconds(3));
    assertThat(last).extracting(Volleys.Landing::last).containsExactly(true);
    assertThat(volleys.size()).isZero();
  }

  @Test
  void aLateTickLandsOneWaveAtATime() {
    volleys.launch(new Volleys.Volley<>(ALICE, "hailstorm", HAIL, NOW, "hail"));

    assertThat(volleys.due(NOW.plusSeconds(10))).hasSize(1);
    assertThat(volleys.due(NOW.plusSeconds(10))).hasSize(1);
    assertThat(volleys.due(NOW.plusSeconds(10))).hasSize(1);
    assertThat(volleys.due(NOW.plusSeconds(10))).isEmpty();
  }

  @Test
  void leavingCallsOffOnlyTheLeaversVolleys() {
    volleys.launch(new Volleys.Volley<>(ALICE, "hailstorm", HAIL, NOW, "a"));
    volleys.launch(new Volleys.Volley<>(ALICE, "meteor", HAIL, NOW, "b"));
    volleys.launch(new Volleys.Volley<>(BOB, "hailstorm", HAIL, NOW, "c"));

    assertThat(volleys.cancelOwnedBy(ALICE)).hasSize(2);
    assertThat(volleys.due(NOW.plusSeconds(1)))
        .extracting(landing -> landing.volley().action())
        .containsExactly("c");
    volleys.clear();
    assertThat(volleys.size()).isZero();
  }

  @Test
  void aPlanNeedsWavesAndSpacing() {
    assertThatThrownBy(() -> new Volleys.Plan(SECOND, 0, SECOND))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Volleys.Plan(SECOND, 2, Duration.ZERO))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Volleys.Plan(SECOND.negated(), 1, SECOND))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(new Volleys.Plan(Duration.ZERO, 1, Duration.ZERO).landing(NOW, 0)).isEqualTo(NOW);
  }
}
