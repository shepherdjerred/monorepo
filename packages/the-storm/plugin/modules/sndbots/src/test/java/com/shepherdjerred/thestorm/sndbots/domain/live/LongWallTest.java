package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import java.util.Optional;
import java.util.Random;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/** Walls too long for one search to see the end of: a body must get round them, not pace behind. */
final class LongWallTest {
  private static final int FLOOR = 3;
  private static final int WHOLE = Integer.MAX_VALUE;

  private static BlockPos at(int x, int z) {
    return new BlockPos(x, FLOOR, z);
  }

  private static TestBlocks walled(int half) {
    return TestBlocks.ground(100, 9, FLOOR)
        .fill(at(50, 50 - half), at(50, 50 + half).offset(0, 3, 0), BlockShape.FULL);
  }

  /** A journey made search by search, each after at most {@code stride} steps of the last. */
  private record Trip(TestBlocks world, BlockPos from, BlockPos to, int stride) {
    /** How many searches it took, or as many as allowed if it never got there. */
    int searches(int most) {
      var search = new LocalSearch(world);
      var lore = new Lore();
      var feet = from.feet();
      var trail = Tolls.NONE.trail();
      for (var made = 1; made < most; made++) {
        lore.toward(to, Pace.WALKING, made);
        var path =
            search.find(
                world,
                SearchRequest.of(feet, Goal.at(to))
                    .with(new Tolls(Tolls.NONE.ground(), Tolls.NONE.whim(), trail))
                    .with(lore));
        lore.learn(path.effort().lessons(), made);
        var steps = path.steps();
        if (path.complete() && steps.size() <= stride) return made;
        if (steps.isEmpty()) return most;
        feet = steps.get(Math.min(stride, steps.size()) - 1).waypoint().pos();
        if (stride < WHOLE) trail = Tolls.Trail.of(steps, 0.2f);
      }
      return most;
    }
  }

  @ParameterizedTest
  @CsvSource({"30,6", "35,6", "40,6", "30,1", "40,1", "40,2147483647"})
  void aLongWallIsRounded(int half, int stride) {
    var trip = new Trip(walled(half), at(45, 50), at(60, 50), stride);
    assertThat(trip.searches(200)).isLessThan(200);
  }

  /** Mazes in which bodies once held on to places they could not get to and toured the map. */
  @Tag("simulation")
  @ParameterizedTest
  @CsvSource({"20,40,6", "45,40,59", "80,25,30"})
  void aBodyInAMazeGetsToItsPostAndStaysThere(int walls, int longest, int seed) {
    var random = new Random(seed);
    var world = TestBlocks.ground(100, 9, FLOOR);
    for (var wall = 0; wall < walls; wall++) {
      var x = random.nextInt(100);
      var z = random.nextInt(100);
      var length = 5 + random.nextInt(longest);
      var far =
          random.nextBoolean() ? at(Math.min(99, x + length), z) : at(x, Math.min(99, z + length));
      world.fill(at(x, z), far.offset(0, 3, 0), BlockShape.FULL);
    }
    var from = at(random.nextInt(100), random.nextInt(100));
    var post = at(random.nextInt(100), random.nextInt(100)).feet();
    var trip = new Expedition(world, from, seed, true);
    var near = 0;
    for (var thought = 0; thought < 400; thought++) {
      trip.walk(Expedition.straight(trip.feet, post), 0.28);
      if (trip.feet.distance(post) <= 2) near++;
    }
    assertThat(near).as("of 400 thoughts, at %s", trip.feet).isGreaterThan(200);
  }

  private static TestBlocks tangle(Random random, int walls) {
    var world = TestBlocks.ground(80, 9, FLOOR);
    for (var wall = 0; wall < walls; wall++) {
      var x = random.nextInt(80);
      var z = random.nextInt(80);
      var length = 5 + random.nextInt(40);
      var far =
          random.nextBoolean() ? at(Math.min(79, x + length), z) : at(x, Math.min(79, z + length));
      world.fill(at(x, z), far.offset(0, 3, 0), BlockShape.FULL);
    }
    return world;
  }

  @Tag("simulation")
  @ParameterizedTest
  @ValueSource(ints = {WHOLE, 6})
  void everyTripThroughATangleOfWallsArrives(int stride) {
    var trips = 0;
    for (var seed = 0; seed < 150; seed++) {
      var random = new Random(seed);
      var world = tangle(random, 20);
      var from = at(random.nextInt(80), random.nextInt(80));
      var to = at(random.nextInt(80), random.nextInt(80));
      if (world.shape(from).blocksMovement() || world.shape(to).blocksMovement()) continue;
      var request = SearchRequest.of(from.feet(), Goal.at(to)).withBudget(1_000_000);
      var whole = new LocalSearch(world).find(world, request);
      if (!whole.complete() || whole.steps().isEmpty()) continue;
      trips++;
      assertThat(new Trip(world, from, to, stride).searches(100))
          .as("world %d, %s to %s", seed, from, to)
          .isLessThan(100);
    }
    assertThat(trips).isEqualTo(118);
  }

  @Test
  void aWayOutThatEndsNearWhereItBeganIsTaken() {
    var world = tangle(new Random(5), 45);
    var request = SearchRequest.of(at(24, 39).feet(), Goal.at(at(48, 37))).withBudget(300);
    var path = new LocalSearch(world).find(world, request);
    assertThat(path.outcome()).isEqualTo(LivePath.Outcome.PARTIAL);
    assertThat(path.effort().shutIn()).isFalse();
  }

  @Tag("simulation")
  @ParameterizedTest
  @CsvSource({"20,2,false", "30,2,false", "35,2,false", "40,2,false", "35,4,false", "35,8,true"})
  void aPilotLeadsItsBodyRoundALongWallToAnEnemyThatMoves(int half, int swing, boolean large) {
    for (var bot = 0; bot < 8; bot++) {
      var trip = new Expedition(walled(half), at(45, 50), bot, large);
      var there =
          trip.arrives(
              tick -> at(62, 50 + (int) (swing * Math.sin(2 * Math.PI * tick / 80))).feet(), 2400);
      assertThat(there).as("bot %d, at %s", bot, trip.feet).isTrue();
    }
  }

  @Test
  void whatWasLearnedOfAPlaceIsForgottenWhenTheGroundThereChanges() {
    var ground =
        BlockGrid.of(
            TestBlocks.ground(64, 9, FLOOR).bounds(),
            (x, y, z) -> y < FLOOR ? Block.SOLID : Block.AIR);
    var lore = new Lore();
    lore.look(ground.publish());
    var lessons = new Lessons(2, Optional.empty());
    lessons.add(Lessons.key(4, FLOOR, 5), 100);
    lessons.add(Lessons.key(40, FLOOR, 5), 100);
    lore.toward(at(20, 5), Pace.WALKING, 0);
    lore.learn(lessons, 0);
    ground.set(at(8, 8), Block.SOLID);
    lore.look(ground.publish());
    assertThat(lore.ticks(4, FLOOR, 5)).isLessThanOrEqualTo(0);
    assertThat(lore.ticks(40, FLOOR, 5)).isEqualTo(100);
  }

  @Test
  void whatWasLearnedFadesAsTheGoalMovesAndWithTime() {
    var lore = new Lore();
    var lessons = new Lessons(1, Optional.empty());
    lessons.add(Lessons.key(4, FLOOR, 5), 100);
    lore.toward(at(20, 5), Pace.WALKING, 0);
    lore.learn(lessons, 0);
    assertThat(lore.ticks(4, FLOOR, 5)).isEqualTo(100);
    assertThat(lore.ticks(5, FLOOR, 5)).isZero();
    for (var swing = 0; swing < 20; swing++)
      lore.toward(at(20, swing % 2 == 0 ? 1 : 9), Pace.WALKING, 10);
    assertThat(lore.ticks(4, FLOOR, 5)).as("to and fro").isEqualTo(100);
    lore.toward(at(32, 5), Pace.WALKING, 10);
    assertThat(lore.ticks(4, FLOOR, 5)).isBetween(30.0, 99.0);
    lore.toward(at(32, 5), Pace.WALKING, 1000);
    assertThat(lore.ticks(4, FLOOR, 5)).isZero();
  }
}
