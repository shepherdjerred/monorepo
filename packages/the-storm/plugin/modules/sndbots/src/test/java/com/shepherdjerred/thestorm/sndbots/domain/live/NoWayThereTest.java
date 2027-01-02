package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/** Places on the way to an errand's end, or there, that nobody can get to. */
@Tag("simulation")
final class NoWayThereTest {
  private static final int FLOOR = 3;

  private static BlockPos at(int x, int z) {
    return new BlockPos(x, FLOOR, z);
  }

  private static TestBlocks boxed(BlockPos middle, int half) {
    var world = TestBlocks.ground(100, 9, FLOOR);
    for (var side = -half; side <= half; side += 2 * half)
      world
          .fill(middle.offset(side, 0, -half), middle.offset(side, 3, half), BlockShape.FULL)
          .fill(middle.offset(-half, 0, side), middle.offset(half, 3, side), BlockShape.FULL);
    return world;
  }

  private static double apart(int x, int z, BlockPos to) {
    return Pace.WALKING.fewest(to.x() - x, 0, to.z() - z);
  }

  /** One that has to get past x 50, and whose map says that the way is at {@code gap}. */
  private static Expedition misled(TestBlocks world, BlockPos gap, BlockPos to) {
    return new Expedition(world, at(40, 20), 1, false)
        .with((x, y, z) ->
            x >= 50 ? apart(x, z, to) : apart(x, z, gap) + apart(gap.x(), gap.z(), to));
  }

  /** A wall right across, its gate at one end filled in since the map was made. */
  @Test
  void aGateOnTheMapThatHasBeenFilledInIsGivenUpForAnother() {
    var world =
        TestBlocks.ground(100, 9, FLOOR)
            .fill(at(50, 0), at(50, 99).offset(0, 3, 0), BlockShape.FULL)
            .fill(at(50, 92), at(50, 95).offset(0, 3, 0), BlockShape.PASSABLE);
    var trip = misled(world, at(50, 10), at(60, 20));
    assertThat(trip.arrives(tick -> at(60, 20).feet(), 1800)).as("at %s", trip.feet).isTrue();
  }

  /** A chasm right across; of the bridge on the map only the pier is left, and another stands. */
  @Test
  void aBridgeOnTheMapThatIsBrokenIsGivenUpForAnother() {
    var world =
        TestBlocks.ground(100, 9, FLOOR)
            .fill(at(48, 0).offset(0, -FLOOR, 0), at(54, 99), BlockShape.PASSABLE)
            .fill(at(51, 10).offset(0, -FLOOR, 0), at(51, 10).offset(0, -1, 0), BlockShape.FULL)
            .fill(at(48, 92).offset(0, -FLOOR, 0), at(54, 94).offset(0, -1, 0), BlockShape.FULL);
    var trip = misled(world, at(50, 10), at(60, 20));
    assertThat(trip.arrives(tick -> at(60, 20).feet(), 1800)).as("at %s", trip.feet).isTrue();
  }

  /** Ground five high with sheer sides; 36 is more than a small search sees all of, 76 than any. */
  @ParameterizedTest
  @CsvSource({"20,600", "36,600", "60,600", "76,3000"})
  void aBodyOnHighGroundOfAnySizeFallsOffItWhenThereIsNoOtherWay(int across, int most) {
    var world =
        TestBlocks.ground(100, 16, FLOOR)
            .fill(at(10, 10), at(9 + across, 9 + across).offset(0, 4, 0), BlockShape.FULL);
    var trip = new Expedition(world, at(20, 20).offset(0, 5, 0), 1, true);
    var end = at(95, 95).feet();
    assertThat(trip.arrives(tick -> end, most)).as("at %s", trip.feet).isTrue();
  }

  @Test
  void anEndThatMovesAboutInASealedBoxIsWaitedFor() {
    var trip = new Expedition(boxed(at(60, 50), 12), at(30, 50), 1, true);
    for (var thought = 0; thought < 400; thought++) {
      var end = at(60, 50 + (int) Math.round(9 * Math.sin(2 * Math.PI * trip.tick / 80))).feet();
      trip.go(new Errand(end));
      if (thought > 40) assertThat(trip.feet.distance(end)).as("%d", trip.tick).isLessThan(26);
    }
    assertThat(trip.positions).as("looked at in 2,000 ticks").isLessThan(200_000);
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void aBodyWaitsByAnEndItCannotGetToAndGoesInOnceItCan(boolean large) {
    var end = at(60, 50).feet();
    var trip = new Expedition(boxed(at(60, 50), 5), at(30, 50), 1, large);
    assertThat(trip.arrives(tick -> end, 1200)).isFalse();
    var searches = trip.searches;
    for (var wait = 0; wait < 200; wait++) {
      trip.go(new Errand(end));
      assertThat(trip.feet.distance(end)).as("after %d", trip.tick).isLessThan(8);
    }
    assertThat(trip.searches - searches).as("searches in fifty seconds").isLessThan(25);
    for (var y = FLOOR; y < FLOOR + 4; y++)
      for (var z = 48; z <= 52; z++) trip.ground.set(new BlockPos(65, y, z), Block.AIR);
    assertThat(trip.arrives(tick -> end, trip.tick + 150))
        .as("sooner than it looks anyway")
        .isTrue();
  }
}
