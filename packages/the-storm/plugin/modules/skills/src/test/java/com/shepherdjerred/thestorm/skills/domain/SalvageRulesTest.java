package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

final class SalvageRulesTest {

  @Test
  void stormGuardsEnforceLevelFiveHundredThreshold() {
    assertThat(SalvageRules.STORM_SALVAGE_MIN_LEVEL).isEqualTo(500);
    assertThat(SalvageRules.STORM_REPAIR_MIN_LEVEL).isEqualTo(500);

    assertThat(SalvageRules.canSalvageStormItem(499)).isFalse();
    assertThat(SalvageRules.canSalvageStormItem(500)).isTrue();
    assertThat(SalvageRules.canRepairStormItem(499)).isFalse();
    assertThat(SalvageRules.canRepairStormItem(500)).isTrue();
  }

  @Test
  void recoveredAmountScalesWithDurabilityAndLevel() {
    assertThat(SalvageRules.recoveredAmount(new SalvageRules.SalvageInput(8, 100, 100, 0)))
        .isEqualTo(4);
    assertThat(SalvageRules.recoveredAmount(new SalvageRules.SalvageInput(8, 100, 100, 1000)))
        .isEqualTo(8);
    assertThat(SalvageRules.recoveredAmount(new SalvageRules.SalvageInput(8, 50, 100, 1000)))
        .isEqualTo(4);
    assertThat(SalvageRules.recoveredAmount(new SalvageRules.SalvageInput(8, 0, 100, 1000)))
        .isZero();
  }

  @Test
  void bookExtractionChanceAndDeterministicRollRespectBoost() {
    assertThat(SalvageRules.bookExtractionChance(0, false)).isZero();
    assertThat(SalvageRules.bookExtractionChance(1000, false)).isEqualTo(0.40);
    assertThat(SalvageRules.bookExtractionChance(1000, true)).isEqualTo(0.55);

    var rngA = new SplittableRandom(99L);
    var rngB = new SplittableRandom(99L);
    int unboosted = 0;
    int boosted = 0;
    for (int i = 0; i < 2000; i++) {
      if (SalvageRules.extractEnchantedBook(500, false, rngA)) {
        unboosted++;
      }
      if (SalvageRules.extractEnchantedBook(500, true, rngB)) {
        boosted++;
      }
    }
    assertThat(boosted).isGreaterThan(unboosted);
  }

  @Test
  void rejectsInvalidInputs() {
    assertThatThrownBy(() -> new SalvageRules.SalvageInput(0, 10, 10, 100))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new SalvageRules.SalvageInput(3, 11, 10, 100))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> SalvageRules.recoveredAmount(3, 1.1, 100))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> SalvageRules.canSalvageStormItem(-1))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
