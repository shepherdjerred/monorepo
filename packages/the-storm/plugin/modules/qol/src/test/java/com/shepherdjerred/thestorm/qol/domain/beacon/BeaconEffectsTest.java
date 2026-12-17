package com.shepherdjerred.thestorm.qol.domain.beacon;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.qol.domain.beacon.BeaconEffects.Selection;
import java.util.OptionalInt;
import org.junit.jupiter.api.Test;

final class BeaconEffectsTest {

  private static final String SPEED = "minecraft:speed";
  private static final String HASTE = "minecraft:haste";
  private static final String JUMP = "minecraft:jump_boost";
  private static final String STRENGTH = "minecraft:strength";
  private static final String REGEN = "minecraft:regeneration";

  @Test
  void anyEffectNeedsItsTier() {
    assertThat(BeaconEffects.valid(new Selection(SPEED, null), 0)).isFalse();
    assertThat(BeaconEffects.valid(new Selection(SPEED, null), 1)).isTrue();
    assertThat(BeaconEffects.valid(new Selection(JUMP, null), 1)).isFalse();
    assertThat(BeaconEffects.valid(new Selection(STRENGTH, null), 3)).isTrue();
    assertThat(BeaconEffects.valid(Selection.NONE, 0)).isTrue();
  }

  @Test
  void secondaryNeedsAFullPyramidAndMatchesThePrimaryOrIsRegeneration() {
    assertThat(BeaconEffects.valid(new Selection(HASTE, HASTE), 3)).isFalse();
    assertThat(BeaconEffects.valid(new Selection(HASTE, HASTE), 4)).isTrue();
    assertThat(BeaconEffects.valid(new Selection(HASTE, REGEN), 4)).isTrue();
    assertThat(BeaconEffects.valid(new Selection(SPEED, JUMP), 4)).isFalse();
  }

  @Test
  void regenerationAndNonBeaconEffectsAreNeverPrimary() {
    assertThat(BeaconEffects.valid(new Selection(REGEN, null), 4)).isFalse();
    assertThat(BeaconEffects.valid(new Selection("minecraft:wither", null), 4)).isFalse();
  }

  @Test
  void normalizeKeepsValidEffectsThenThePrimaryThenNothing() {
    var full = new Selection(STRENGTH, REGEN);
    assertThat(BeaconEffects.normalize(full, 4)).isEqualTo(full);
    // The live map2 beacon at -842 34 -11566: haste II on a two-layer pyramid.
    assertThat(BeaconEffects.normalize(new Selection(HASTE, HASTE), 2))
        .isEqualTo(new Selection(HASTE, null));
    assertThat(BeaconEffects.normalize(new Selection(STRENGTH, REGEN), 1))
        .isEqualTo(Selection.NONE);
    // Smalusion's map2 beacon: stored effects with no pyramid at all.
    assertThat(BeaconEffects.normalize(new Selection(SPEED, null), 0)).isEqualTo(Selection.NONE);
  }

  @Test
  void pyramidTierCountsCompleteLayersFromTheTop() {
    BeaconPyramid.Probe twoLayers =
        (dx, dy, dz) -> dy >= -2 ? BeaconPyramid.Cell.BASE : BeaconPyramid.Cell.OTHER;
    assertThat(BeaconPyramid.tier(twoLayers, 64)).isEqualTo(OptionalInt.of(2));
    assertThat(BeaconPyramid.tier((dx, dy, dz) -> BeaconPyramid.Cell.BASE, 64))
        .isEqualTo(OptionalInt.of(4));
    assertThat(BeaconPyramid.tier((dx, dy, dz) -> BeaconPyramid.Cell.OTHER, 64))
        .isEqualTo(OptionalInt.of(0));
  }

  @Test
  void pyramidTierStopsAtTheBottomOfTheWorld() {
    assertThat(BeaconPyramid.tier((dx, dy, dz) -> BeaconPyramid.Cell.BASE, 2))
        .isEqualTo(OptionalInt.of(2));
  }

  @Test
  void aHoleInALayerEndsThePyramid() {
    BeaconPyramid.Probe holed =
        (dx, dy, dz) ->
            dy == -2 && dx == 2 && dz == -2 ? BeaconPyramid.Cell.OTHER : BeaconPyramid.Cell.BASE;
    assertThat(BeaconPyramid.tier(holed, 64)).isEqualTo(OptionalInt.of(1));
  }

  @Test
  void anUnloadedChunkLeavesTheTierUnknown() {
    BeaconPyramid.Probe edge =
        (dx, dy, dz) -> dx == 3 ? BeaconPyramid.Cell.UNLOADED : BeaconPyramid.Cell.BASE;
    assertThat(BeaconPyramid.tier(edge, 64)).isEmpty();
  }

  @Test
  void aHoleProvesTheTierEvenWhenAnEarlierCellIsUnloaded() {
    BeaconPyramid.Probe holedEdge =
        (dx, dy, dz) -> {
          if (dy == -2 && dx == -2) {
            return BeaconPyramid.Cell.UNLOADED;
          }
          return dy == -2 && dx == 2 ? BeaconPyramid.Cell.OTHER : BeaconPyramid.Cell.BASE;
        };
    assertThat(BeaconPyramid.tier(holedEdge, 64)).isEqualTo(OptionalInt.of(1));
  }
}
