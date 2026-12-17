package com.shepherdjerred.thestorm.sndbots.domain.difficulty;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

/**
 * Superhuman reflexes: every competence lever plays at least as well as the fair best, keeps the
 * order of skill, and reaches its cheat limit at the top; fair levers still refuse cheat values.
 */
final class CheatingLeversTest {

  private static boolean atLeastAsStrong(Lever lever, double value, double than) {
    return lever.lowerIsBetter() ? value <= than : value >= than;
  }

  @Test
  void cheatingIsMonotoneInSkillAndReachesEveryCheatLimitAtTheTop() {
    for (var lever : Lever.values()) {
      if (lever == Lever.AGGRESSION) continue;
      var previous = LeverCurves.cheating(LeverCurves.at(0)).get(lever);
      assertThat(atLeastAsStrong(lever, previous, lever.best()))
          .as("%s at skill 0 is at least the fair best", lever.key())
          .isTrue();
      for (var step = 1; step <= 100; step++) {
        var value = LeverCurves.cheating(LeverCurves.at(step / 100.0)).get(lever);
        assertThat(atLeastAsStrong(lever, value, previous)).as(lever.key()).isTrue();
        previous = value;
      }
      assertThat(LeverCurves.cheating(LeverCurves.at(1)).get(lever))
          .as(lever.key())
          .isEqualTo(lever.cheatLimit());
    }
  }

  @Test
  void theCheatLimitsAreTheSpecifiedSuperhumanValues() {
    var top = LeverCurves.cheating(LeverCurves.at(1));
    assertThat(top.superhuman()).isTrue();
    assertThat(top.reactionMs()).isEqualTo(50);
    assertThat(top.reactionTicks()).isEqualTo(1);
    assertThat(top.aimErrorDeg()).isEqualTo(0.05);
    assertThat(top.turnRateDegPerTick()).isEqualTo(180);
    assertThat(top.cps()).isEqualTo(20);
    assertThat(top.minClickGapTicks()).isEqualTo(1);
    assertThat(top.awarenessRadius()).isEqualTo(96);
    assertThat(top.decisionTemperature()).isEqualTo(0.01);
    assertThat(top.predictionQuality()).isEqualTo(1);
    assertThat(top.coordination()).isEqualTo(1);
    assertThat(top.technique()).isEqualTo(1);
  }

  @Test
  void cheatingLeavesAggressionAloneAndRefusesToCheatTwice() {
    var fair = LeverCurves.at(0.4).with(Lever.AGGRESSION, 0.2);
    var cheating = LeverCurves.cheating(fair);
    assertThat(cheating.aggression()).isEqualTo(0.2);
    assertThat(cheating.with(Lever.CPS, 18).superhuman()).isTrue();
    assertThatThrownBy(() -> LeverCurves.cheating(cheating))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void fairLeversRefuseCheatValuesAndCheatingLeversRefusePastTheLimit() {
    var fair = LeverCurves.at(1);
    assertThat(fair.superhuman()).isFalse();
    assertThatThrownBy(() -> fair.with(Lever.CPS, 20)).isInstanceOf(IllegalArgumentException.class);
    var cheating = LeverCurves.cheating(fair);
    assertThatThrownBy(() -> cheating.with(Lever.CPS, 21))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> cheating.with(Lever.REACTION_MS, 40))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
