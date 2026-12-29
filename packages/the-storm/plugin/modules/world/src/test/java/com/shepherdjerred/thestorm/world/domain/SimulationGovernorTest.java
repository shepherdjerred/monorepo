package com.shepherdjerred.thestorm.world.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.world.domain.SimulationGovernor.EmergencySettings;
import java.time.Instant;
import org.junit.jupiter.api.Test;

final class SimulationGovernorTest {

  private static final Instant T0 = Instant.parse("2026-12-19T22:00:00Z");
  private static final EmergencySettings DISTANCE = new EmergencySettings(true, false);
  private static final EmergencySettings MONSTERS = new EmergencySettings(false, true);
  private static final EmergencySettings BOTH = new EmergencySettings(true, true);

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

  @Test
  void emergencyWaitsForAFullMinuteAbove50AtTheOccupiedFloor() {
    var governor = new SimulationGovernor();
    var floorAt = reachFloor(governor, BOTH);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(10, 70, 10));
    governor.observe(floorAt.plusSeconds(59), 51, true, BOTH);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(10, 70, 10));

    governor.observe(floorAt.plusSeconds(60), 50, true, BOTH);
    governor.observe(floorAt.plusSeconds(61), 51, true, BOTH);
    governor.observe(floorAt.plusSeconds(120), 51, true, BOTH);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(10, 70, 10));
    assertThat(governor.observe(floorAt.plusSeconds(121), 51, true, BOTH)).isZero();
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(8, 50, 10));
  }

  @Test
  void independentSwitchesCanArmAndRevertWithoutChangingTheOtherTrial() {
    var governor = new SimulationGovernor();
    var floorAt = reachFloor(governor, DISTANCE);
    governor.observe(floorAt.plusSeconds(60), 55, true, DISTANCE);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(8, 70, 10));

    governor.observe(floorAt.plusSeconds(61), 55, true, BOTH);
    governor.observe(floorAt.plusSeconds(120), 55, true, BOTH);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(8, 70, 10));
    governor.observe(floorAt.plusSeconds(121), 55, true, MONSTERS);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(10, 50, 10));

    governor.observe(floorAt.plusSeconds(122), 55, true, EmergencySettings.OFF);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(10, 70, 10));
    governor.observe(floorAt.plusSeconds(123), 55, true, MONSTERS);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(10, 70, 10));
  }

  @Test
  void threeContinuousMinutesBelow30RestoreTheFloorBeforeNormalRecovery() {
    var governor = new SimulationGovernor();
    var floorAt = reachFloor(governor, BOTH);
    governor.observe(floorAt.plusSeconds(60), 51, true, BOTH);
    var coolAt = floorAt.plusSeconds(61);
    governor.observe(coolAt, 29, true, BOTH);
    governor.observe(coolAt.plusSeconds(179), 30, true, BOTH);

    var coolAgain = coolAt.plusSeconds(180);
    governor.observe(coolAgain, 29, true, BOTH);
    governor.observe(coolAgain.plusSeconds(179), 29, true, BOTH);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(8, 50, 10));
    assertThat(governor.observe(coolAgain.plusSeconds(180), 29, true, BOTH)).isZero();
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(10, 70, 10));

    governor.observe(coolAgain.plusSeconds(181), 29, true, BOTH);
    assertThat(governor.observe(coolAgain.plusSeconds(361), 29, true, BOTH)).isEqualTo(1);
  }

  @Test
  void emptyWorldsEndAnActiveTrialAndForgetItsDwell() {
    var governor = new SimulationGovernor();
    var floorAt = reachFloor(governor, BOTH);
    governor.observe(floorAt.plusSeconds(60), 55, true, BOTH);
    governor.observe(floorAt.plusSeconds(61), 55, false, BOTH);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(10, 70, 10));

    governor.observe(floorAt.plusSeconds(62), 55, true, BOTH);
    governor.observe(floorAt.plusSeconds(121), 55, true, BOTH);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(10, 70, 10));
    governor.observe(floorAt.plusSeconds(122), 55, true, BOTH);
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(8, 50, 10));

    governor.restoreCeiling();
    assertThat(governor.limits()).isEqualTo(new SimulationGovernor.Limits(15, 200, 50));
  }

  private static Instant reachFloor(SimulationGovernor governor, EmergencySettings switches) {
    var at = T0;
    governor.observe(at, 55, true, switches);
    for (var level = SimulationGovernor.CEILING - 1; level >= SimulationGovernor.FLOOR; level--) {
      at = at.plusSeconds(60);
      assertThat(governor.observe(at, 55, true, switches)).isEqualTo(level);
    }
    return at;
  }
}
