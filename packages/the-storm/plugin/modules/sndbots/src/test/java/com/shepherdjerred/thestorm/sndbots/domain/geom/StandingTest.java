package com.shepherdjerred.thestorm.sndbots.domain.geom;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

final class StandingTest {

  /** Whether a body stands with one block, {@code box}, in the cell at the origin. */
  private static boolean stands(AABB box, double x, double y, double z) {
    return Standing.on(
        new Vec3(x, y, z), cell -> cell.equals(new BlockPos(0, 0, 0)) ? List.of(box) : List.of());
  }

  private static AABB box(double width, double height) {
    return new AABB(new Vec3(0, 0, 0), new Vec3(width, height, 1));
  }

  @Test
  void anyPartOfTheFeetOnABlockHoldsABodyUp() {
    assertThat(stands(box(1, 1), 0.5, 1, 0.5)).isTrue();
    assertThat(stands(box(1, 1), 1.05, 1, 0.5)).as("0.25 of the foot on it").isTrue();
    assertThat(stands(box(1, 1), 1.25, 1, 1.25)).as("a corner").isTrue();
    assertThat(stands(box(1, 1), 1.3, 1, 0.5)).as("only touching").isFalse();
  }

  @Test
  void theTopIsAsHighAsTheBlockIs() {
    assertThat(stands(box(1, 0.5), 0.5, 0.5, 0.5)).isTrue();
    assertThat(stands(box(1, 0.5), 0.5, 1, 0.5)).as("over a slab").isFalse();
    assertThat(stands(box(1, 1.5), 0.5, 1.5, 0.5)).as("on a fence").isTrue();
    assertThat(stands(box(1, 1.5), 0.5, 1, 0.5)).as("inside a fence").isFalse();
  }

  @Test
  void onlyTheUpperHalfOfAStairIsAWholeBlockHigh() {
    assertThat(stands(box(0.5, 1), 0.7, 1, 0.5)).isTrue();
    assertThat(stands(box(0.5, 1), 0.85, 1, 0.5)).isFalse();
  }

  @Test
  void aBodyJustOffTheGroundStandsAndOneThatHasJumpedDoesNot() {
    assertThat(stands(box(1, 1), 0.5, 1.04, 0.5)).isTrue();
    assertThat(stands(box(1, 1), 0.5, 1.06, 0.5)).isFalse();
    assertThat(stands(box(1, 2), 1.31, 1, 0.5)).as("beside a wall").isFalse();
  }
}
