package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.data.Offset.offset;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import java.util.HashSet;
import java.util.List;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

/** What a search does with its budget, what moves its choice, and when a path has to be redone. */
final class SearchTest {
  private static final BlockPos START = new BlockPos(20, 3, 32);

  private static TestBlocks field() {
    return TestBlocks.ground(64, 12, 3);
  }

  /** Walls on three sides of the start, open only behind it. */
  private static TestBlocks pocket() {
    return field()
        .fill(new BlockPos(30, 3, 12), new BlockPos(30, 8, 52), BlockShape.FULL)
        .fill(new BlockPos(8, 3, 12), new BlockPos(30, 8, 12), BlockShape.FULL)
        .fill(new BlockPos(8, 3, 52), new BlockPos(30, 8, 52), BlockShape.FULL);
  }

  private static LivePath find(TestBlocks world, SearchRequest request) {
    return new LocalSearch(world).find(world, request);
  }

  @Test
  void craterFieldsAreCrossedAsCheaplyAsAnUnlimitedSearchWould() {
    var town = new SyntheticTown(new SplittableRandom(3));
    town.blast(new BlockPos(84, 0, 20), new BlockPos(130, 0, 66), 25);
    var random = new SplittableRandom(11);
    var search = new LocalSearch(town.blocks);
    var complete = 0;
    for (var trip = 0; trip < 120; trip++) {
      var from = town.street(86 + random.nextInt(20), 22 + random.nextInt(40));
      var to = town.street(from.x() + 20 + random.nextInt(4), from.z() + random.nextInt(4));
      if (town.aloft(from) || town.aloft(to)) continue;
      var request = SearchRequest.of(from.feet(), Goal.within(to, 1));
      var bounded = search.find(town.blocks, request);
      var unlimited = search.find(town.blocks, request.withBudget(1_000_000));
      assertThat(bounded.complete()).as("%s to %s", from, to).isEqualTo(unlimited.complete());
      if (!bounded.complete()) continue;
      complete++;
      assertThat(bounded.cost()).isCloseTo(unlimited.cost(), offset(0.01));
      Replay.carryOut(town.blocks, new Tools(1, 0), from, bounded);
    }
    assertThat(complete).as("trips made").isGreaterThan(20);
  }

  /** Goes as far as each search says and searches again, until it is there; how many it took. */
  private static int goes(TestBlocks world, Goal goal, int budget) {
    var search = new LocalSearch(world);
    var at = START.feet();
    for (var go = 1; go <= 12; go++) {
      var path = search.find(world, SearchRequest.of(at, goal).withBudget(budget));
      assertThat(path.steps()).as("go %d from %s", go, at).isNotEmpty();
      if (path.complete()) return go;
      assertThat(path.outcome()).isEqualTo(LivePath.Outcome.PARTIAL);
      assertThat(path.effort().expanded()).isEqualTo(budget);
      assertThat(path.steps().getLast().cell().feet().distance(at)).isGreaterThan(4);
      at = path.steps().getLast().waypoint().pos();
    }
    throw new AssertionError("still behind the wall at " + at);
  }

  /**
   * What a coarse map knows of {@link #pocket()}: from inside, it is round one end or the other.
   */
  private static double roundTheEnds(int x, int y, int z) {
    if (x > 30 || z < 12 || z > 52) return 0;
    var pace = Pace.WALKING;
    return Math.min(
        pace.fewest(x - 7, 0, z - 11) + pace.fewest(50 - 7, 0, 32 - 11),
        pace.fewest(x - 7, 0, z - 53) + pace.fewest(50 - 7, 0, 32 - 53));
  }

  @Test
  void aBigWallIsRoundedInAFewPartialGoes() {
    var goal = Goal.at(new BlockPos(50, 3, 32));
    assertThat(goes(pocket(), goal, 900)).as("enough to see round the pocket").isLessThan(4);
    var guided = goal.guided(SearchTest::roundTheEnds);
    assertThat(goes(pocket(), guided, 150)).as("far too few, but guided").isLessThan(8);
  }

  @Test
  void aGuideThatKnowsTheWayRoundSparesTheSearch() {
    var world = pocket();
    var goal = Goal.at(new BlockPos(50, 3, 32));
    var alone = find(world, SearchRequest.of(START.feet(), goal).withBudget(1_000_000));
    var guided =
        find(
            world,
            SearchRequest.of(START.feet(), goal.guided(SearchTest::roundTheEnds))
                .withBudget(1_000_000));
    assertThat(guided.cost()).isCloseTo(alone.cost(), offset(0.01));
    assertThat(guided.effort().expanded()).isLessThan(alone.effort().expanded() / 2);
  }

  @Test
  void theSameQuestionAlwaysHasTheSameAnswer() {
    var town = new SyntheticTown(new SplittableRandom(5));
    var fresh = town.street(20, 20).feet();
    var tolls =
        new Tolls((x, y, z) -> x & 1, new Tolls.Whim(42, 0.2f), new Tolls.Trail(List.of(), 0.1f));
    var request =
        SearchRequest.of(fresh, Goal.at(town.street(44, 36)))
            .with(tolls)
            .with(Abilities.ON_FOOT.with(new Tools(9, 16)));
    var worn = new LocalSearch(town.blocks);
    for (var other = 0; other < 20; other++)
      worn.find(
          town.blocks,
          SearchRequest.of(
              town.street(30 + other, 40).feet(), Goal.at(town.street(60, 20 + other))));
    assertThat(worn.find(town.blocks, request)).isEqualTo(find(town.blocks, request));
  }

  @Test
  void crowdsSpreadAndATrailHolds() {
    var world = field();
    var goal = Goal.at(START.offset(24, 0, 9));
    var ways = new HashSet<List<BlockPos>>();
    for (var automaton = 0; automaton < 8; automaton++) {
      var tolls =
          new Tolls(Tolls.NONE.ground(), new Tolls.Whim(automaton, 0.3f), Tolls.NONE.trail());
      var path = find(world, SearchRequest.of(START.feet(), goal).with(tolls));
      assertThat(path.ticks())
          .isLessThan(find(world, SearchRequest.of(START.feet(), goal)).ticks() * 1.3);
      ways.add(path.steps().stream().map(Step::cell).toList());
    }
    assertThat(ways).hasSizeGreaterThan(4);

    var first =
        find(
            world,
            SearchRequest.of(START.feet(), goal)
                .with(new Tolls(Tolls.NONE.ground(), new Tolls.Whim(1, 0.1f), Tolls.NONE.trail())));
    var held =
        new Tolls(
            Tolls.NONE.ground(), new Tolls.Whim(2, 0.1f), Tolls.Trail.of(first.steps(), 0.5f));
    assertThat(find(world, SearchRequest.of(START.feet(), goal).with(held)).steps())
        .extracting(Step::cell)
        .isEqualTo(first.steps().stream().map(Step::cell).toList());
  }

  @Test
  void dangerousGroundIsGoneRound() {
    var world = field();
    Tolls.Ground fuse = (x, y, z) -> Math.abs(x - 30) < 4 && Math.abs(z - 32) < 4 ? 100 : 0;
    var path =
        find(
            world,
            SearchRequest.of(START.feet(), Goal.at(START.offset(20, 0, 0)))
                .with(new Tolls(fuse, Tolls.NONE.whim(), Tolls.NONE.trail())));
    assertThat(path.complete()).isTrue();
    assertThat(path.steps()).allMatch(step -> fuse.ticks(step.cell().x(), 0, step.cell().z()) == 0);
  }

  /** A passage one block wide with a trench across it from x = 20, bridged as far as it says. */
  private static TestBlocks trench(int width, int bridged) {
    return TestBlocks.ground(64, 16, 8)
        .fill(new BlockPos(4, 3, 32), new BlockPos(59, 7, 32), BlockShape.PASSABLE)
        .fill(new BlockPos(20, 0, 32), new BlockPos(19 + width, 2, 32), BlockShape.PASSABLE)
        .fill(new BlockPos(20, 2, 32), new BlockPos(19 + bridged, 2, 32), BlockShape.FULL);
  }

  private static LivePath across(TestBlocks world, Tolls.Ground toll) {
    return find(
        world,
        SearchRequest.of(new Vec3(12.5, 3, 32.5), Goal.at(new BlockPos(32, 3, 32)))
            .with(new Tolls(toll, Tolls.NONE.whim(), Tolls.NONE.trail())));
  }

  /** It was held up on a block of the bridge, and leapt over that and off the end. */
  @Test
  void aBadPlaceOnABridgeIsNotLeaptOver() {
    for (var bad = 20; bad < 27; bad++) {
      var held = bad;
      var path = across(trench(7, 7), (x, y, z) -> x == held && y == 3 && z == 32 ? 60 : 0);
      assertThat(path.complete()).isTrue();
      assertThat(path.steps())
          .as("held up at %d", bad)
          .noneMatch(step -> step.waypoint().hop() == Hop.LEAP)
          .extracting(Step::cell)
          .contains(new BlockPos(bad, 3, 32));
    }
  }

  @Test
  void aBadPlaceIsLeaptOverWhenThereIsNoOtherWay() {
    var path = across(trench(3, 0), (x, y, z) -> x >= 16 && x <= 24 ? 60 : 0);
    assertThat(path.complete()).isTrue();
    assertThat(path.steps()).anyMatch(step -> step.waypoint().hop() == Hop.LEAP);
  }

  @Test
  void aPathIsGoodUntilItsNextStepsChange() {
    var world = field();
    var search = new LocalSearch(world);
    var steps =
        search.find(world, SearchRequest.of(START.feet(), Goal.at(START.offset(20, 0, 0)))).steps();
    var ahead = new ShortRange.Ahead(START, steps, 5, Abilities.ON_FOOT);
    assertThat(search.recheck(world, ahead)).isEqualTo(new Recheck(Recheck.Verdict.HOLDS, 5));
    world.set(START.offset(8, 0, 0), BlockShape.FULL);
    assertThat(search.recheck(world, ahead).holds()).as("beyond five steps").isTrue();
    world.cobweb(START.offset(4, 0, 0));
    assertThat(search.recheck(world, ahead)).isEqualTo(new Recheck(Recheck.Verdict.DEARER, 3));
    world.set(START.offset(3, 0, 0), BlockShape.FULL);
    assertThat(search.recheck(world, ahead)).isEqualTo(new Recheck(Recheck.Verdict.BLOCKED, 2));
  }

  @Test
  void diggingAlreadyDoneIsNoReasonToPlanAgain() {
    var world = TestBlocks.ground(20, 16, 14);
    var from = new BlockPos(4, 5, 8);
    world.set(from, BlockShape.PASSABLE).set(from.up(), BlockShape.PASSABLE);
    var able = Abilities.ON_FOOT.with(new Tools(8, 4));
    var search = new LocalSearch(world);
    var steps =
        search
            .find(world, SearchRequest.of(from.feet(), Goal.at(from.offset(4, 0, 0))).with(able))
            .steps();
    var ahead = new ShortRange.Ahead(from, steps, 5, able);
    assertThat(search.recheck(world, ahead).holds()).isTrue();
    world.set(from.offset(1, 1, 0), BlockShape.PASSABLE);
    assertThat(search.recheck(world, ahead).holds()).as("half dug").isTrue();
    world.set(from.offset(2, 2, 0), BlockShape.LIQUID);
    assertThat(search.recheck(world, ahead)).isEqualTo(new Recheck(Recheck.Verdict.BLOCKED, 1));
    var bare = new ShortRange.Ahead(from, steps, 5, Abilities.ON_FOOT);
    assertThat(search.recheck(world, bare).verdict()).isEqualTo(Recheck.Verdict.BLOCKED);
  }

  @Test
  void nowhereToGoIsSaidPlainly() {
    var world = TestBlocks.ground(20, 16, 8);
    var pit = new BlockPos(8, 5, 8);
    world.fill(pit, pit.offset(0, 2, 0), BlockShape.PASSABLE);
    var path =
        find(world, SearchRequest.of(new Vec3(8.5, 5, 8.5), Goal.at(new BlockPos(14, 8, 8))));
    assertThat(path.outcome()).isEqualTo(LivePath.Outcome.NONE);
    assertThat(path.effort()).isEqualTo(new LivePath.Effort(1, true));
  }
}
