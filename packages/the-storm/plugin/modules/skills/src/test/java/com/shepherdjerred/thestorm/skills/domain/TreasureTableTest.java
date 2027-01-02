package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.EnumSet;
import java.util.HashSet;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

final class TreasureTableTest {
  private static final TreasureTable EXCAVATION = ShippedSkills.config().treasure().excavation();
  private static final TreasureTable FISHING = ShippedSkills.config().treasure().fishing();

  @Test
  void lowLevelRollsOnlyProduceMaterials() {
    var rng = new SplittableRandom(42L);
    int excHits = 0;
    int fishHits = 0;
    for (int i = 0; i < 2000; i++) {
      var exc = EXCAVATION.roll(0, true, rng);
      if (exc.isPresent()) {
        excHits++;
        assertThat(exc.get().kind()).isEqualTo(TreasureTable.DropKind.MATERIAL);
      }
      var fish = FISHING.roll(0, true, rng);
      if (fish.isPresent()) {
        fishHits++;
        assertThat(fish.get().kind()).isEqualTo(TreasureTable.DropKind.MATERIAL);
      }
    }
    assertThat(excHits).isPositive();
    assertThat(fishHits).isPositive();
  }

  @Test
  void highLevelRollsUnlockAllDropKindsAndBoostIncreasesRate() {
    var excKinds = EnumSet.noneOf(TreasureTable.DropKind.class);
    var fishKinds = EnumSet.noneOf(TreasureTable.DropKind.class);

    int excBase = 0;
    int excBoosted = 0;
    int fishBase = 0;
    int fishBoosted = 0;

    var rngBase = new SplittableRandom(1234L);
    var rngBoosted = new SplittableRandom(1234L);
    for (int i = 0; i < 5000; i++) {
      if (EXCAVATION.roll(1000, false, rngBase).isPresent()) {
        excBase++;
      }
      var eb = EXCAVATION.roll(1000, true, rngBoosted);
      if (eb.isPresent()) {
        excBoosted++;
        excKinds.add(eb.get().kind());
      }
      if (FISHING.roll(1000, false, rngBase).isPresent()) {
        fishBase++;
      }
      var fb = FISHING.roll(1000, true, rngBoosted);
      if (fb.isPresent()) {
        fishBoosted++;
        fishKinds.add(fb.get().kind());
      }
    }

    assertThat(excBoosted).isGreaterThan(excBase);
    assertThat(fishBoosted).isGreaterThan(fishBase);
    assertThat(excKinds).containsExactlyInAnyOrder(TreasureTable.DropKind.values());
    assertThat(fishKinds).containsExactlyInAnyOrder(TreasureTable.DropKind.values());
  }

  @Test
  void excavationNeverDropsGlowstoneDust() {
    var rng = new SplittableRandom(99L);
    var itemKeys = new HashSet<String>();
    for (int level : new int[] {0, 100, 1000}) {
      for (int i = 0; i < 5000; i++) {
        EXCAVATION.roll(level, true, rng).ifPresent(drop -> itemKeys.add(drop.itemKey()));
      }
    }
    assertThat(itemKeys).contains("iron_nugget", "diamond").doesNotContain("glowstone_dust");
  }

  @Test
  void rejectsInvalidLevelAndDropArguments() {
    var rng = new SplittableRandom(7L);
    assertThatThrownBy(() -> EXCAVATION.roll(-1, false, rng))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> FISHING.roll(1001, false, rng))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () -> new TreasureTable.TreasureDrop(" ", 1, TreasureTable.DropKind.MATERIAL))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () -> new TreasureTable.TreasureDrop("diamond", 0, TreasureTable.DropKind.MATERIAL))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
