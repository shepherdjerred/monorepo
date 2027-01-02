package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.app.battle.Danger;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import java.util.BitSet;
import java.util.List;
import java.util.Optional;
import java.util.function.Predicate;
import org.junit.jupiter.api.Test;

final class KeepClearTest {

  private static final Vec3 FEET = new Vec3(16.5, 1, 16.5);

  /** Flat ground at y 0, and {@code solid} blocks besides. */
  private static VoxelGrid ground(Predicate<BlockPos> solid) {
    var bounds = new GridBounds(new BlockPos(0, 0, 0), 32, 6, 32);
    var blocks = new BitSet(bounds.volume());
    for (var x = 0; x < 32; x++) {
      for (var y = 0; y < 6; y++) {
        for (var z = 0; z < 32; z++) {
          var cell = new BlockPos(x, y, z);
          blocks.set(bounds.index(x, y, z), y == 0 || solid.test(cell));
        }
      }
    }
    return new VoxelGrid(bounds, blocks, blocks, blocks);
  }

  private static Danger danger(double x, double z) {
    return new Danger(new Spot(x, 1, z), 6, Optional.empty());
  }

  @Test
  void aBotOutOfReachStaysOnItsWay() {
    assertThat(KeepClear.way(FEET, List.of(danger(25, 16.5)), ground(cell -> false))).isEmpty();
    assertThat(KeepClear.way(FEET, List.of(), ground(cell -> false))).isEmpty();
  }

  @Test
  void aBotInReachRunsStraightAway() {
    var way = KeepClear.way(FEET, List.of(danger(18.5, 16.5)), ground(cell -> false));
    assertThat(way).contains(FEET.plus(-3, 0, 0));
  }

  @Test
  void aBotRunsAlongAWallInItsWay() {
    var wall = ground(cell -> cell.x() == 14);
    var to = KeepClear.way(FEET, List.of(danger(18.5, 16.5)), wall).orElseThrow();
    assertThat(to.x()).isGreaterThan(15);
    assertThat(Math.abs(to.z() - FEET.z())).isGreaterThan(2);
  }

  @Test
  void aBotBetweenTwoDangersLeavesSideways() {
    var dangers = List.of(danger(19.5, 16.5), danger(13.5, 16.5));
    var to = KeepClear.way(FEET, dangers, ground(cell -> false)).orElseThrow();
    assertThat(Math.abs(to.z() - FEET.z())).isGreaterThan(2.9);
  }

  @Test
  void onlyTheFeetAreOverruled() {
    var look = new BodyCommand.Look(90, 0);
    var swing = new BodyCommand.Swing();
    var commands =
        KeepClear.instead(
            List.of(
                new BodyCommand.MoveToward(new Vec3(1, 1, 1), false),
                new BodyCommand.Jump(),
                look,
                swing,
                new BodyCommand.Stop()),
            FEET);
    assertThat(commands)
        .containsExactly(
            look, swing, new BodyCommand.Sneak(false), new BodyCommand.MoveToward(FEET, true));
  }
}
