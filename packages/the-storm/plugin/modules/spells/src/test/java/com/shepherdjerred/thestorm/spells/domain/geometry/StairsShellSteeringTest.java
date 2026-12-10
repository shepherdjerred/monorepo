package com.shepherdjerred.thestorm.spells.domain.geometry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.data.Offset.offset;

import org.junit.jupiter.api.Test;

final class StairsShellSteeringTest {

  private static final BlockPos ORIGIN = new BlockPos(0, 64, 0);

  @Test
  void stairsClimbOneBlockForEveryBlockForward() {
    assertThat(Shapes.stairs(ORIGIN, Facing.EAST, 3))
        .containsExactly(new BlockPos(0, 64, 0), new BlockPos(1, 65, 0), new BlockPos(2, 66, 0));
    assertThat(Shapes.stairs(ORIGIN, Facing.NORTH, 2))
        .containsExactly(new BlockPos(0, 64, 0), new BlockPos(0, 65, -1));
    assertThatThrownBy(() -> Shapes.stairs(ORIGIN, Facing.EAST, 0))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void aShellIsHollowAndHasNoGaps() {
    var radius = 4;
    var shell = Shapes.shell(ORIGIN, radius);

    assertThat(shell).doesNotContain(ORIGIN, ORIGIN.above(), ORIGIN.offset(2, 0, 0));
    assertThat(shell).contains(ORIGIN.offset(radius, 0, 0), ORIGIN.offset(0, radius, 0));
    // Walking straight out from the centre along any axis crosses the shell.
    for (var step : new int[][] {{1, 0, 0}, {-1, 0, 0}, {0, 1, 0}, {0, -1, 0}, {0, 0, 1}}) {
      var crosses = false;
      for (var distance = 0; distance <= radius; distance++) {
        crosses |=
            shell.contains(
                ORIGIN.offset(step[0] * distance, step[1] * distance, step[2] * distance));
      }
      assertThat(crosses).isTrue();
    }
    assertThat(shell).allMatch(pos -> pos.distanceSquared(ORIGIN) <= radius * radius);
  }

  @Test
  void frightenedCreaturesRunStraightAwayAlongTheGround() {
    var away = Steering.awayFrom(new Vec3(0, 64, 0), new Vec3(3, 70, 4), 10);

    assertThat(away.x()).isCloseTo(9, offset(1e-9));
    assertThat(away.y()).isEqualTo(70);
    assertThat(away.z()).isCloseTo(12, offset(1e-9));
    assertThat(Steering.awayFrom(Vec3.ZERO, Vec3.ZERO, 5)).isEqualTo(new Vec3(5, 0, 0));
  }
}
