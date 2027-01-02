package com.shepherdjerred.thestorm.sndbots.domain.map;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

final class BlockGridTest {

  private static final BlockPos CELL = new BlockPos(3, -2, 5);

  private final BlockGrid grid =
      new BlockGrid(new GridBounds(new BlockPos(-4, -4, -4), 12, 12, 12));

  @Test
  void rememberEverythingAboutABlock() {
    var stair =
        new BlockGrid.Block(
            BlockShape.STAIRS, true, false, StairQuarters.NORTH_WEST | StairQuarters.NORTH_EAST);
    assertThat(grid.at(CELL)).isEqualTo(BlockGrid.Block.AIR);
    assertThat(grid.set(CELL, stair)).isTrue();
    assertThat(grid.at(CELL)).isEqualTo(stair);
    assertThat(grid.halfStepQuarters(3, -2, 5)).isEqualTo(stair.halfSteps());
  }

  @Test
  void countOnlyRealChanges() {
    assertThat(grid.set(CELL, BlockGrid.Block.AIR)).isFalse();
    assertThat(grid.revision()).isZero();
    grid.set(CELL, BlockGrid.Block.SOLID);
    assertThat(grid.revision()).isEqualTo(1);
  }

  @Test
  void copiesAndGridsTakenEarlierDoNotChange() {
    var copy = grid.copy();
    var photograph = VoxelGrid.from(grid);
    grid.set(CELL, BlockGrid.Block.SOLID);
    assertThat(copy.shape(CELL)).isEqualTo(BlockShape.PASSABLE);
    assertThat(photograph.blocksMovement(CELL)).isFalse();
  }

  @Test
  void raysMeetTheSameBlocksAsInABakedGrid() {
    var random = new SplittableRandom(4);
    for (var n = 0; n < 200; n++) {
      grid.set(grid.bounds().cell(random.nextInt(grid.bounds().volume())), BlockGrid.Block.SOLID);
    }
    var baked = VoxelGrid.from(grid);
    for (var n = 0; n < 500; n++) {
      var from = point(random);
      var to = point(random);
      for (var layer : VoxelGrid.Layer.values()) {
        assertThat(grid.raycast(from, to, layer)).isEqualTo(baked.raycast(from, to, layer));
      }
    }
  }

  private static Vec3 point(SplittableRandom random) {
    return new Vec3(
        random.nextDouble(-3.9, 7.9), random.nextDouble(-3.9, 7.9), random.nextDouble(-3.9, 7.9));
  }
}
