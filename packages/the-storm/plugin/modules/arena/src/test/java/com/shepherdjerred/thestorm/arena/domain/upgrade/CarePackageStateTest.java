package com.shepherdjerred.thestorm.arena.domain.upgrade;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.HashSet;
import java.util.Random;
import org.junit.jupiter.api.Test;

final class CarePackageStateTest {

  @Test
  void tierSelectionMatchesWaveMilestones() {
    assertThat(CarePackageTier.forWave(5, false)).isEqualTo(CarePackageTier.IRON);
    assertThat(CarePackageTier.forWave(15, false)).isEqualTo(CarePackageTier.IRON);
    assertThat(CarePackageTier.forWave(10, true)).isEqualTo(CarePackageTier.DIAMOND);
    assertThat(CarePackageTier.forWave(20, true)).isEqualTo(CarePackageTier.DIAMOND);
    assertThat(CarePackageTier.forWave(30, true)).isEqualTo(CarePackageTier.NETHERITE);
    assertThat(CarePackageTier.forWave(50, true)).isEqualTo(CarePackageTier.NETHERITE);
    assertThat(CarePackageTier.forWave(70, true)).isEqualTo(CarePackageTier.NETHERITE);
  }

  @Test
  void bossHeartsGrowMaxHealthAndRerollsAcrossActs() {
    var state = new CarePackageState();
    assertThat(state.targetMaxHealth()).isEqualTo(20.0);
    assertThat(state.rerolls()).isEqualTo(1);

    for (var boss = 1; boss <= 7; boss++) {
      state.grantBossHeart();
    }

    assertThat(state.heartContainers()).isEqualTo(7);
    assertThat(state.targetMaxHealth()).isEqualTo(34.0);
    assertThat(state.maxHealthDelta()).isEqualTo(14.0);
    assertThat(state.rerolls()).isEqualTo(8);
  }

  @Test
  void draftsAlwaysOfferThreeDistinctPerksAndNeverRepeatOwnedPerks() {
    var state = new CarePackageState();
    var random = new Random(42L);

    for (var i = 1; i <= 14; i++) {
      var wave = i * 5;
      var boss = wave % 10 == 0;
      var draft = state.enqueue(wave, boss, random);
      assertThat(draft.options()).hasSize(3);
      assertThat(new HashSet<>(draft.options())).hasSize(3);
      for (var option : draft.options()) {
        if (!option.repeatable()) {
          assertThat(state.has(option)).isFalse();
        }
      }
      var claimed = state.claim(0).orElseThrow();
      if (!claimed.perk().repeatable()) {
        assertThat(state.has(claimed.perk())).isTrue();
      }
    }
  }

  @Test
  void rerollSpendsTokenAndRefreshesDraftInPlace() {
    var state = new CarePackageState();
    var random = new Random(7L);
    var original = state.enqueue(5, false, random);
    assertThat(state.rerolls()).isEqualTo(1);

    var rerolled = state.reroll(random).orElseThrow();

    assertThat(state.rerolls()).isZero();
    assertThat(state.pendingCount()).isEqualTo(1);
    assertThat(rerolled.wave()).isEqualTo(5);
    assertThat(rerolled.tier()).isEqualTo(original.tier());
    assertThat(rerolled.options()).doesNotContainAnyElementsOf(original.options());
    assertThat(state.reroll(random)).isEmpty();
  }

  @Test
  void sizeFormsAreMutuallyExclusiveAndRespectHealthRules() {
    var state = new CarePackageState();
    var random = new Random(123L);
    for (var i = 0; i < 6; i++) {
      state.grantBossHeart();
    }
    // Exhaust all non-size Netherite perks until one size form appears, then claim it.
    CarePackagePerk claimedSize = null;
    for (var attempt = 0; attempt < 20 && claimedSize == null; attempt++) {
      var draft = state.enqueue(30, true, random);
      var colossusIdx = draft.options().indexOf(CarePackagePerk.COLOSSUS_FRAME);
      var vexIdx = draft.options().indexOf(CarePackagePerk.VEX_FORM);
      if (colossusIdx >= 0) {
        claimedSize = state.claim(colossusIdx).orElseThrow().perk();
      } else if (vexIdx >= 0) {
        claimedSize = state.claim(vexIdx).orElseThrow().perk();
      } else {
        state.claim(0);
      }
    }
    assertThat(claimedSize).isNotNull();
    var opposite = requireNonNull(claimedSize).conflictsWith().orElseThrow();
    for (var check = 0; check < 10; check++) {
      var next = state.enqueue(50, true, random);
      assertThat(next.options()).doesNotContain(opposite);
      state.claim(0);
    }
    if (claimedSize == CarePackagePerk.VEX_FORM) {
      assertThat(state.targetMaxHealth()).isEqualTo(CarePackageState.VEX_MAX_HEALTH_CAP);
    } else {
      assertThat(state.targetMaxHealth()).isGreaterThanOrEqualTo(34.0);
    }
  }
}
