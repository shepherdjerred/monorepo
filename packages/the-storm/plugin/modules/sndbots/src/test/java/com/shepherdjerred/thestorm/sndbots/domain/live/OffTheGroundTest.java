package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;

/** Bodies that are not standing in a cell, and falls that stop being safe. */
final class OffTheGroundTest {
  private static final int FLOOR = 3;

  private static LivePath find(TestBlocks world, Vec3 feet, BlockPos goal) {
    return new LocalSearch(world).find(world, SearchRequest.of(feet, Goal.at(goal)));
  }

  private static Recheck recheck(TestBlocks world, BlockPos from, LivePath path, int count) {
    return new LocalSearch(world)
        .recheck(world, new ShortRange.Ahead(from, path.steps(), count, Abilities.ON_FOOT));
  }

  @ParameterizedTest
  @ValueSource(ints = {33, 40, 43, 90})
  void aBodyFallingFromHighUpPlansFromWhereItWillLand(int height) {
    var path =
        find(
            TestBlocks.ground(20, 100, FLOOR),
            new Vec3(8.5, height, 8.5),
            new BlockPos(12, FLOOR, 8));
    assertThat(path.complete()).isTrue();
    assertThat(path.steps().getFirst().cell()).isEqualTo(new BlockPos(8, FLOOR, 8));
  }

  @ParameterizedTest
  @EnumSource(names = {"PANE", "FENCE", "FULL"})
  void aBodyFallingBesideAWallIsNotHeldUpByIt(BlockShape shape) {
    var world =
        TestBlocks.ground(20, 20, FLOOR)
            .fill(new BlockPos(7, FLOOR, 0), new BlockPos(7, 14, 19), shape);
    for (var height = 5.25; height < 14; height += 0.25) {
      var path = find(world, new Vec3(8.2, height, 8.5), new BlockPos(12, FLOOR, 8));
      assertThat(path.complete()).as("from %s", height).isTrue();
    }
  }

  @ParameterizedTest
  @CsvSource({"PANE,4", "FENCE,4.5"})
  void aBodyOnTopOfAPostStandsThere(BlockShape shape, double top) {
    var world = TestBlocks.ground(20, 20, FLOOR).set(new BlockPos(7, FLOOR, 8), shape);
    var path = find(world, new Vec3(8.2, top, 8.5), new BlockPos(12, FLOOR, 8));
    assertThat(path.complete()).isTrue();
    assertThat(path.steps().getFirst().waypoint().hop()).isEqualTo(Hop.DROP);
  }

  /**
   * By a sliver of its feet on the next block but one, with a wall in the corner between. It cannot
   * walk round that, for there is nothing to walk on.
   */
  @ParameterizedTest
  @ValueSource(ints = {0, 1})
  void aBodyHeldUpOnlyAcrossAWalledCornerDropsOff(int up) {
    var top = FLOOR + 2;
    var world =
        TestBlocks.ground(20, 20, FLOOR)
            .fill(new BlockPos(9, FLOOR, 4), new BlockPos(12, top - 1, 12), BlockShape.FULL)
            .set(new BlockPos(9, top + up, 8), BlockShape.FULL);
    var path = find(world, new Vec3(8.712, top, 8.714), new BlockPos(4, FLOOR, 8));
    assertThat(path.complete()).isTrue();
    assertThat(path.steps().getFirst().waypoint().hop()).isEqualTo(Hop.DROP);
  }

  @ParameterizedTest
  @ValueSource(doubles = {0, 0.3, 0.5, 0.6, 0.7, 0.8, 0.9, 0.99, 1, 1.1, 1.25, 2, 5})
  void aPathFromAJumpingBodyHolds(double height) {
    var world =
        TestBlocks.ground(20, 20, FLOOR)
            .fill(new BlockPos(9, FLOOR, 0), new BlockPos(9, FLOOR, 7), BlockShape.FULL);
    for (var x = 8.1; x < 9; x += 0.2)
      for (var z = 7.1; z < 9; z += 0.2) {
        var feet = new Vec3(x, FLOOR + height, z);
        var path = find(world, feet, new BlockPos(14, FLOOR, 8));
        assertThat(path.complete()).isTrue();
        assertThat(recheck(world, Starts.base(feet), path, 5).holds()).as("from %s", feet).isTrue();
      }
  }

  @Test
  void aStepFromAJumpingBodyIsStillBlockedByAWall() {
    var world = TestBlocks.ground(20, 20, FLOOR);
    var feet = new Vec3(8.5, FLOOR + 0.7, 8.5);
    var path = find(world, feet, new BlockPos(14, FLOOR, 8));
    world.set(path.steps().get(1).cell(), BlockShape.FULL);
    assertThat(recheck(world, Starts.base(feet), path, 5))
        .isEqualTo(new Recheck(Recheck.Verdict.BLOCKED, 1));
  }

  /** A ledge eight above a pool one deep, and a way off it into the water. */
  private static TestBlocks pool() {
    return TestBlocks.empty(20, 20, 20)
        .fill(new BlockPos(0, 10, 0), new BlockPos(8, 10, 19), BlockShape.FULL)
        .fill(new BlockPos(0, 2, 0), new BlockPos(19, 2, 19), BlockShape.FULL)
        .fill(new BlockPos(0, 3, 0), new BlockPos(19, 3, 19), BlockShape.LIQUID);
  }

  @Test
  void aFallIntoWaterThatNoLongerBreaksItIsOff() {
    var from = new BlockPos(6, 11, 8);
    var world = pool();
    var path = find(world, from.feet(), new BlockPos(13, 3, 8));
    var drop = path.steps().stream().map(step -> step.waypoint().hop()).toList().indexOf(Hop.DROP);
    var landing = path.steps().get(drop).cell();
    assertThat(recheck(world, from, path, drop + 1).holds()).isTrue();

    world.set(landing.offset(0, 0, 1), BlockShape.FULL);
    assertThat(recheck(world, from, path, 8))
        .as("a rim to land on")
        .isEqualTo(new Recheck(Recheck.Verdict.BLOCKED, drop));

    var drained = pool().fill(new BlockPos(0, 3, 0), new BlockPos(19, 3, 19), BlockShape.PASSABLE);
    assertThat(recheck(drained, from, path, drop + 1))
        .as("no water")
        .isEqualTo(new Recheck(Recheck.Verdict.BLOCKED, drop));
  }
}
