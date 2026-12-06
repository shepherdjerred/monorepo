package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

final class SkillPerksTest {

  @Test
  void passivesAreBoundedAndStartAtVanilla() {
    assertThat(SkillPerks.extraDropChance(0)).isZero();
    assertThat(SkillPerks.extraDropChance(1000)).isEqualTo(0.25);
    assertThat(SkillPerks.combatDamageMultiplier(0)).isEqualTo(1.0);
    assertThat(SkillPerks.combatDamageMultiplier(1000)).isEqualTo(1.1);
    assertThat(SkillPerks.fallDamageMultiplier(0)).isEqualTo(1.0);
    assertThat(SkillPerks.fallDamageMultiplier(1000)).isEqualTo(0.75);
  }

  @Test
  void extendedPerkFormulasAreBoundedAndMonotonic() {
    assertThat(SkillPerks.bleedChance(0)).isZero();
    assertThat(SkillPerks.bleedChance(1000)).isEqualTo(0.25);
    assertThat(SkillPerks.bleedTicks(0)).isEqualTo(2);
    assertThat(SkillPerks.bleedTicks(1000)).isEqualTo(6);

    assertThat(SkillPerks.critChance(0)).isZero();
    assertThat(SkillPerks.critChance(1000)).isEqualTo(0.20);
    assertThat(SkillPerks.dodgeChance(0)).isZero();
    assertThat(SkillPerks.dodgeChance(1000)).isEqualTo(0.20);
    assertThat(SkillPerks.rollChance(0)).isZero();
    assertThat(SkillPerks.rollChance(1000)).isEqualTo(0.50);
    assertThat(SkillPerks.arrowRetrievalChance(0)).isZero();
    assertThat(SkillPerks.arrowRetrievalChance(1000)).isEqualTo(0.50);

    assertThat(SkillPerks.autoSmeltChance(0)).isZero();
    assertThat(SkillPerks.autoSmeltChance(1000)).isEqualTo(0.25);
    assertThat(SkillPerks.doubleSmeltChance(0)).isZero();
    assertThat(SkillPerks.doubleSmeltChance(1000)).isEqualTo(0.25);
    assertThat(SkillPerks.brewingSpeedMultiplier(0)).isEqualTo(1.0);
    assertThat(SkillPerks.brewingSpeedMultiplier(1000)).isEqualTo(2.0);
    assertThat(SkillPerks.salvageYieldMultiplier(0)).isEqualTo(0.5);
    assertThat(SkillPerks.salvageYieldMultiplier(1000)).isEqualTo(1.0);
    assertThat(SkillPerks.arcaneForgingKeepChance(0)).isZero();
    assertThat(SkillPerks.arcaneForgingKeepChance(1000)).isEqualTo(0.50);
    assertThat(SkillPerks.arcaneSalvageChance(0)).isZero();
    assertThat(SkillPerks.arcaneSalvageChance(1000)).isEqualTo(0.40);

    assertThat(SkillPerks.cookingSaturationBonus(0)).isZero();
    assertThat(SkillPerks.cookingSaturationBonus(1000)).isEqualTo(4.0);
    assertThat(SkillPerks.explorationLuckBonus(0)).isZero();
    assertThat(SkillPerks.explorationLuckBonus(1000)).isEqualTo(2.0);
    assertThat(SkillPerks.seafaringSpeedMultiplier(0)).isEqualTo(1.0);
    assertThat(SkillPerks.seafaringSpeedMultiplier(1000)).isEqualTo(1.2);
    assertThat(SkillPerks.seafaringBreathMultiplier(0)).isEqualTo(1.0);
    assertThat(SkillPerks.seafaringBreathMultiplier(1000)).isEqualTo(1.5);
    assertThat(SkillPerks.tradingDiscountFraction(0)).isZero();
    assertThat(SkillPerks.tradingDiscountFraction(1000)).isEqualTo(0.20);
    assertThat(SkillPerks.tradingBarterBonusChance(0)).isZero();
    assertThat(SkillPerks.tradingBarterBonusChance(1000)).isEqualTo(0.25);
  }

  @Test
  void levelsOutsideTheCurveAreRejected() {
    assertThatThrownBy(() -> SkillPerks.extraDropChance(-1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> SkillPerks.combatDamageMultiplier(1001))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> SkillPerks.bleedChance(-1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> SkillPerks.tradingDiscountFraction(1001))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
