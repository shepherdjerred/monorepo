package com.shepherdjerred.thestorm.sndbots.domain.bond;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Lever;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Levers;
import org.junit.jupiter.api.Test;

/** Covers bond aura lever boosts and strict range clamping. */
final class BondLeversTest {

  @Test
  void strangerAndFamiliarLeaveLeversUnchanged() {
    var base = new Levers(300, 3.0, 20, 8, 0.5, 0.4, 40, 0.5, 0.5, 0.5, false);
    assertThat(BondLevers.boosted(base, BondLevel.STRANGER)).isEqualTo(base);
    assertThat(BondLevers.boosted(base, BondLevel.FAMILIAR)).isEqualTo(base);
  }

  @Test
  void superhumanLeversAreAlreadyPastEveryBoost() {
    var superhuman =
        com.shepherdjerred.thestorm.sndbots.domain.difficulty.LeverCurves.cheating(
            new Levers(300, 4.0, 20, 8, 0.5, 0.4, 40, 0.5, 0.5, 0.5, false));
    assertThat(BondLevers.boosted(superhuman, BondLevel.SWORN_SHIELD)).isEqualTo(superhuman);
  }

  @Test
  void higherLevelsBoostReactionAimAndCoordinationWithoutTouchingOtherLevers() {
    var base = new Levers(300, 4.0, 20, 8, 0.5, 0.4, 40, 0.5, 0.5, 0.5, false);
    var boosted = BondLevers.boosted(base, BondLevel.SWORN_SHIELD);

    assertThat(boosted.reactionMs()).isEqualTo(255.0);
    assertThat(boosted.aimErrorDeg()).isEqualTo(3.52);
    assertThat(boosted.coordination()).isEqualTo(0.65);
    assertThat(boosted.turnRateDegPerTick()).isEqualTo(base.turnRateDegPerTick());
    assertThat(boosted.cps()).isEqualTo(base.cps());
    assertThat(boosted.aggression()).isEqualTo(base.aggression());
  }

  @Test
  void boostedValuesClampStrictlyToLegalLeverBounds() {
    var maxed =
        new Levers(
            Lever.REACTION_MS.min(),
            Lever.AIM_ERROR_DEG.min(),
            20,
            8,
            0.5,
            0.4,
            40,
            0.95,
            0.5,
            0.5,
            false);
    var boosted = BondLevers.boosted(maxed, BondLevel.SWORN_SHIELD);

    assertThat(boosted.reactionMs()).isEqualTo(Lever.REACTION_MS.min());
    assertThat(boosted.aimErrorDeg()).isEqualTo(Lever.AIM_ERROR_DEG.min());
    assertThat(boosted.coordination()).isEqualTo(Lever.COORDINATION.max());
  }
}
