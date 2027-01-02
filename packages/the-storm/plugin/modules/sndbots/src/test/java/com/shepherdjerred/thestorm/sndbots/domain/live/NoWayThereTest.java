package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/** Places on the planned way, or at its end, that nobody can get to any more. */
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

  /** Follows a plan that, like the tactics' own, starts from the nearest point of the way. */
  private static void follow(Expedition trip, List<Vec3> plan, int most) {
    while (trip.tick < most && trip.feet.distance(plan.getLast()) > 2) {
      var next = plan.stream().min(Comparator.comparingDouble(trip.feet::distance)).orElseThrow();
      var rest = plan.subList(plan.indexOf(next), plan.size());
      trip.go(Errand.along(rest.stream().map(point -> new Waypoint(point, Hop.WALK)).toList()));
    }
    assertThat(trip.tick).as("ticks to get there, at %s", trip.feet).isLessThan(most);
  }

  @ParameterizedTest
  @ValueSource(ints = {30, 35})
  void aPlanThroughASealedBoxIsGivenUpForItsEnd(int x) {
    var plan = new ArrayList<Vec3>();
    for (var step = 11; step <= x; step++) plan.add(at(step, 50).feet());
    for (var step = 51; step <= 90; step++) plan.add(at(x, step).feet());
    var world = boxed(at(x, 50), 2);
    follow(new Expedition(world, at(10, 50), 1, true), plan, 1200);
  }

  @Test
  void aPierLeftOfABrokenBridgeIsNotWaitedUnder() {
    var world =
        TestBlocks.ground(100, 9, FLOOR)
            .fill(at(34, 49), at(34, 51).offset(0, 3, 0), BlockShape.FULL);
    var plan = new ArrayList<Vec3>();
    for (var step = 11; step <= 60; step++)
      plan.add(at(step, 50).offset(0, step > 30 && step < 40 ? 4 : 0, 0).feet());
    follow(new Expedition(world, at(10, 50), 1, true), plan, 1200);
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
      trip.go(Expedition.straight(trip.feet, end));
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
      trip.go(Expedition.straight(trip.feet, end));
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
