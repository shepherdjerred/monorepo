package com.shepherdjerred.thestorm.world.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import org.junit.jupiter.api.Test;

final class SimulationGovernorTest {

  private static final Instant T0 = Instant.parse("2026-12-19T22:00:00Z");

  @Test
  void theSixLevelsRunFromVanillaToTodaysCeilings() {
    assertThat(SimulationGovernor.limits(0)).isEqualTo(new SimulationGovernor.Limits(10, 70, 10));
    assertThat(SimulationGovernor.limits(1)).isEqualTo(new SimulationGovernor.Limits(11, 96, 18));
    assertThat(SimulationGovernor.limits(2)).isEqualTo(new SimulationGovernor.Limits(12, 122, 26));
    assertThat(SimulationGovernor.limits(3)).isEqualTo(new SimulationGovernor.Limits(13, 148, 34));
    assertThat(SimulationGovernor.limits(4)).isEqualTo(new SimulationGovernor.Limits(14, 174, 42));
    assertThat(SimulationGovernor.limits(5)).isEqualTo(new SimulationGovernor.Limits(15, 200, 50));
    assertThatThrownBy(() -> SimulationGovernor.limits(6))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void aHotMinuteStepsDownAndTheFloorHolds() {
    var governor = new SimulationGovernor();
    assertThat(governor.observe(T0, 46, true)).isEqualTo(5);
    assertThat(governor.observe(T0.plusSeconds(59), 50, true)).isEqualTo(5);
    assertThat(governor.observe(T0.plusSeconds(60), 45.1, true)).isEqualTo(4);
    assertThat(governor.limits()).isEqualTo(SimulationGovernor.limits(4));

    var at = T0.plusSeconds(60);
    for (var level = 4; level >= 0; level--) {
      assertThat(governor.observe(at.plusSeconds(59), 80, true)).isEqualTo(level);
      at = at.plusSeconds(60);
      assertThat(governor.observe(at, 80, true)).isEqualTo(Math.max(0, level - 1));
    }
    assertThat(governor.observe(at.plusSeconds(120), 80, true)).isZero();
  }

  @Test
  void aCoolThreeMinutesStepsUpAndFurtherCoolStepsOnceAMinute() {
    var governor = new SimulationGovernor();
    governor.observe(T0, 50, true);
    governor.observe(T0.plusSeconds(60), 50, true);
    assertThat(governor.level()).isEqualTo(4);

    var cool = T0.plusSeconds(61);
    assertThat(governor.observe(cool, 29.9, true)).isEqualTo(4);
    assertThat(governor.observe(cool.plusSeconds(179), 10, true)).isEqualTo(4);
    assertThat(governor.observe(cool.plusSeconds(180), 10, true)).isEqualTo(5);
    assertThat(governor.observe(cool.plusSeconds(240), 10, true)).isEqualTo(5);
  }

  @Test
  void theBandHoldsAndBreaksAStreak() {
    var governor = new SimulationGovernor();
    governor.observe(T0, 50, true);
    assertThat(governor.observe(T0.plusSeconds(50), 40, true)).isEqualTo(5);
    assertThat(governor.observe(T0.plusSeconds(50), 46, true)).isEqualTo(5);
    assertThat(governor.observe(T0.plusSeconds(109), 46, true)).isEqualTo(5);
    assertThat(governor.observe(T0.plusSeconds(110), 46, true)).isEqualTo(4);

    assertThat(governor.observe(T0.plusSeconds(111), 30, true)).isEqualTo(4);
    assertThat(governor.observe(T0.plusSeconds(111), 45, true)).isEqualTo(4);
  }

  @Test
  void anEmptyServerClimbsOnceAMinuteWithoutTheCoolWait() {
    var governor = new SimulationGovernor();
    governor.observe(T0, 60, true);
    governor.observe(T0.plusSeconds(60), 60, true);
    assertThat(governor.level()).isEqualTo(4);

    assertThat(governor.observe(T0.plusSeconds(61), 80, false)).isEqualTo(4);
    assertThat(governor.observe(T0.plusSeconds(119), 80, false)).isEqualTo(4);
    assertThat(governor.observe(T0.plusSeconds(120), 80, false)).isEqualTo(5);
    assertThat(governor.observe(T0.plusSeconds(121), 5, false)).isEqualTo(5);
  }

  @Test
  void restoringTheCeilingForgetsTheStreak() {
    var governor = new SimulationGovernor();
    governor.observe(T0, 50, true);
    governor.observe(T0.plusSeconds(60), 50, true);
    governor.restoreCeiling();
    assertThat(governor.level()).isEqualTo(5);
    assertThat(governor.observe(T0.plusSeconds(61), 80, true)).isEqualTo(5);
    assertThat(governor.observe(T0.plusSeconds(121), 80, true)).isEqualTo(4);
  }
}
