package com.shepherdjerred.thestorm.spells.domain.geometry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.data.Offset.offset;

import java.util.HashSet;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;

final class ArcsAndPullTest {

  private static final BlockPos BASE = new BlockPos(10, 64, 0);

  @Test
  void aRampartIsWideAndTallWithItsEndsBentBackTowardTheCaster() {
    // The caster looks east (+x), so the rampart runs north-south and its ends bend west.
    var rampart = Arcs.rampart(BASE, Facing.EAST, 7, 3);

    var footprint = rampart.stream().filter(pos -> pos.y() == 64).toList();
    assertThat(rampart).hasSize(footprint.size() * 3);
    assertThat(footprint).extracting(BlockPos::z).contains(-3, -2, -1, 0, 1, 2, 3);
    assertThat(footprint).contains(BASE, new BlockPos(8, 64, 3), new BlockPos(8, 64, -3));
    assertThat(footprint).allMatch(pos -> pos.x() <= BASE.x());
    assertThat(new HashSet<>(rampart)).hasSameSizeAs(rampart);
  }

  @Test
  void everyColumnOfTheRampartTouchesTheNextAlongAnEdge() {
    var footprint = Arcs.rampart(BASE, Facing.NORTH, 7, 1);

    for (var pos : footprint) {
      var neighbours =
          footprint.stream()
              .filter(other -> Math.abs(other.x() - pos.x()) + Math.abs(other.z() - pos.z()) == 1)
              .count();
      assertThat(neighbours).as("%s has a face-neighbour", pos).isPositive();
    }
  }

  @Test
  void aNarrowRampartIsStraight() {
    assertThat(Arcs.rampart(BASE, Facing.SOUTH, 3, 1)).allMatch(pos -> pos.z() == BASE.z());
    assertThatThrownBy(() -> Arcs.rampart(BASE, Facing.SOUTH, 4, 1))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void aDragHeadsForTheCentreAndNeverOvershoots() {
    var centre = new Vec3(0, 64, 0);

    var far = Pull.toward(centre, new Vec3(10, 64, 0), 0.5);
    var near = Pull.toward(centre, new Vec3(0.6, 64, 0), 0.5);

    assertThat(far.x()).isCloseTo(-0.5, offset(1.0e-9));
    assertThat(near.x()).isCloseTo(-0.3, offset(1.0e-9));
    assertThat(Pull.toward(centre, new Vec3(0.1, 64, 0), 0.5)).isEqualTo(Vec3.ZERO);
  }

  @Test
  void aSwirlSpinsSidewaysPullsInAndLifts() {
    var swirl = Pull.swirl(new Vec3(0, 64, 0), new Vec3(3, 64, 0), new Pull.Spin(0.4, 0.2, 0.3));

    assertThat(swirl.x()).isCloseTo(-0.2, offset(1.0e-9));
    assertThat(swirl.z()).isCloseTo(0.4, offset(1.0e-9));
    assertThat(swirl.y()).isCloseTo(0.3, offset(1.0e-9));
  }

  @Test
  void scatteredLandingsStayWithinTheirRing() {
    var origin = new Vec3(0, 64, 0);
    var points =
        Pull.scatter(origin, new Pull.Ring(8, 16), 50, RandomGenerator.of("L64X128MixRandom"));

    assertThat(points).hasSize(50);
    assertThat(points)
        .allSatisfy(point -> {
          assertThat(point.y()).isEqualTo(64);
          assertThat(point.minus(origin).length()).isBetween(8.0, 16.0);
        });
    assertThatThrownBy(() -> new Pull.Ring(9, 8)).isInstanceOf(IllegalArgumentException.class);
  }
}
