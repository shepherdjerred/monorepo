package com.shepherdjerred.thestorm.spells.domain.temporary;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** Temporary leaves are recognised through the changes the world makes to them, and only those. */
final class FoliageTest {

  private static final String PLACED =
      "minecraft:oak_leaves[distance=7,persistent=true,waterlogged=false]";

  @Test
  void onlyPersistentLeavesCount() {
    assertThat(Foliage.persistentLeaves(PLACED)).isTrue();
    assertThat(
            Foliage.persistentLeaves(
                "minecraft:oak_leaves[distance=7,persistent=false,waterlogged=false]"))
        .isFalse();
    assertThat(Foliage.persistentLeaves("minecraft:oak_log[axis=y]")).isFalse();
    assertThat(Foliage.persistentLeaves("minecraft:air")).isFalse();
  }

  @Test
  void aLeafWhoseDistanceOrWaterChangedIsStillTheOnePlaced() {
    assertThat(
            Foliage.settle(
                PLACED, "minecraft:oak_leaves[distance=1,persistent=true,waterlogged=false]"))
        .isEqualTo(PLACED);
    assertThat(
            Foliage.settle(
                PLACED, "minecraft:oak_leaves[distance=7,persistent=true,waterlogged=true]"))
        .isEqualTo(PLACED);
  }

  @Test
  void anythingElseIsLeftAsItIs() {
    var birch = "minecraft:birch_leaves[distance=7,persistent=true,waterlogged=false]";
    var decaying = "minecraft:oak_leaves[distance=7,persistent=false,waterlogged=false]";
    var stone = "minecraft:stone";

    assertThat(Foliage.settle(PLACED, birch)).isEqualTo(birch);
    assertThat(Foliage.settle(PLACED, decaying)).isEqualTo(decaying);
    assertThat(Foliage.settle(PLACED, stone)).isEqualTo(stone);
    assertThat(Foliage.settle("minecraft:stone", "minecraft:dirt")).isEqualTo("minecraft:dirt");
  }

  @Test
  void theRevertTakesItsLeavesDownAfterTheWorldTouchedThem() {
    var record =
        new TemporaryBlock(
            new BlockKey("minecraft:overworld", 0, 64, 0),
            "minecraft:air",
            PLACED,
            java.time.Instant.EPOCH);
    var touched = "minecraft:oak_leaves[distance=2,persistent=true,waterlogged=true]";

    assertThat(RevertRule.decide(record, Foliage.settle(PLACED, touched), false))
        .isEqualTo(RevertRule.Action.RESTORE);
  }
}
