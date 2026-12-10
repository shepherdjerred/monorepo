package com.shepherdjerred.thestorm.spells.domain.geometry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import java.util.HashSet;
import org.junit.jupiter.api.Test;

/** The shapes of the tier IV and V spells: rings, shockwave bands, falloff, cones and trees. */
final class RingsConesTreesTest {

  private static final BlockPos ORIGIN = new BlockPos(0, 64, 0);

  @Test
  void aRingGoesRoundOnceAtItsRadius() {
    var ring = Rings.circle(ORIGIN, 8);

    assertThat(ring)
        .doesNotHaveDuplicates()
        .allSatisfy(pos -> {
          assertThat(pos.y()).isEqualTo(64);
          assertThat(Math.hypot(pos.x(), pos.z())).isBetween(7.5, 8.5);
        });
    assertThat(ring).contains(new BlockPos(8, 64, 0), new BlockPos(0, 64, -8));
    // Roughly the circumference, not a filled disc.
    assertThat(ring.size()).isBetween(40, 70);
  }

  @Test
  void shockwaveBandsRollOutInEqualSteps() {
    var first = Rings.wave(0, 3, 9);
    var last = Rings.wave(2, 3, 9);

    assertThat(first).isEqualTo(new Rings.Band(0, 3));
    assertThat(last).isEqualTo(new Rings.Band(6, 9));
    assertThat(last.contains(Vec3.ZERO, new Vec3(7, 5, 0))).as("height ignored").isTrue();
    assertThat(last.contains(Vec3.ZERO, new Vec3(2, 0, 0))).isFalse();
    assertThatThrownBy(() -> Rings.wave(3, 3, 9)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void aBlastFallsOffEvenlyToItsRim() {
    assertThat(Rings.falloff(0, 5, 10, 1)).isEqualTo(10.0);
    assertThat(Rings.falloff(5, 5, 10, 1)).isEqualTo(1.0);
    assertThat(Rings.falloff(2.5, 5, 10, 0)).isCloseTo(5.0, within(1.0e-9));
    assertThat(Rings.falloff(5.1, 5, 10, 1)).isZero();
  }

  @Test
  void aConeHoldsWhatLiesAheadWithinItsAngle() {
    var cone = new Cone(Vec3.ZERO, new Vec3(0, 0, 2), 16, 35);

    assertThat(cone.contains(new Vec3(0, 0, 10))).isTrue();
    assertThat(cone.contains(new Vec3(5, 0, 10))).as("27 degrees off").isTrue();
    assertThat(cone.contains(new Vec3(10, 0, 10))).as("45 degrees off").isFalse();
    assertThat(cone.contains(new Vec3(0, 0, -3))).as("behind").isFalse();
    assertThat(cone.contains(new Vec3(0, 0, 17))).as("too far").isFalse();
    assertThat(cone.slice(new Vec3(0, 0, 5), 4, 6)).isTrue();
    assertThat(cone.slice(new Vec3(0, 0, 5), 6, 8)).isFalse();
    assertThat(cone.at(4)).isEqualTo(new Vec3(0, 0, 4));
    assertThat(cone.widthAt(10)).isCloseTo(2 * 10 * Math.tan(Math.toRadians(35)), within(1e-9));
  }

  @Test
  void aTreeIsATrunkUnderADomeThatNeverOverlapsIt() {
    var tree = Trees.grow(ORIGIN, 7, 3);

    assertThat(tree.trunk()).hasSize(7).first().isEqualTo(ORIGIN);
    assertThat(tree.crown()).isEqualTo(new BlockPos(0, 70, 0));
    var logs = new HashSet<>(tree.trunk());
    assertThat(tree.canopy())
        .isNotEmpty()
        .doesNotHaveDuplicates()
        .allSatisfy(leaf -> {
          assertThat(logs).doesNotContain(leaf);
          assertThat(leaf.y()).isGreaterThanOrEqualTo(69);
          assertThat(leaf.distanceSquared(tree.crown())).isLessThanOrEqualTo(9);
        });
    assertThat(tree.canopy()).contains(new BlockPos(0, 73, 0), new BlockPos(3, 70, 0));
  }
}
