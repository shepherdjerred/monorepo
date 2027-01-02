package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.map.Boxes;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.RandomWorlds;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;

/** A flood comes to just those cells the map's steps lead to. */
final class ReachTest {

  private static final Goal NOWHERE =
      Goal.in(new BlockPos(0, 0, 0), new BlockPos(0, 0, 0), (x, y, z) -> false);

  @ParameterizedTest
  @EnumSource(RandomWorlds.Style.class)
  void comesToWhereverTheStepsOfTheMapLead(RandomWorlds.Style style) {
    var far = 0;
    for (var seed = 0; seed < 60; seed++) {
      var random = new SplittableRandom(2000 + seed);
      var world = RandomWorlds.world(style, random);
      var graph = RandomWorlds.graph(world);
      if (graph.nodeCount() == 0) continue;
      var view = view(world);
      var flood = new Flood(view);
      for (var harm = 0; harm <= 4; harm += 2) {
        var from = random.nextInt(graph.nodeCount());
        var reach = flood.from(view, ask(graph.feet(from), harm, NOWHERE));
        var least = least(graph, from, harm);
        for (var node = 0; node < graph.nodeCount(); node++) {
          var known = reach.harm(graph.cell(node)).orElse(Integer.MAX_VALUE);
          assertThat(known)
              .as("%s %d: %s to %s", style, seed, graph.cell(from), graph.cell(node))
              .isEqualTo(least[node]);
          if (least[node] != Integer.MAX_VALUE) far++;
        }
        assertThat(reach.met()).isFalse();
      }
    }
    assertThat(far).as("cells come to").isGreaterThan(500);
  }

  private static SearchRequest ask(Vec3 feet, int harm, Goal goal) {
    var able = new Abilities(Pace.WALKING, new Abilities.Injury(harm, 0), Optional.empty());
    return SearchRequest.of(feet, goal).with(able);
  }

  /** Level ground 64 blocks each way, three high, cut in two by a trench from x = 30 to 33. */
  private static BlockGrid cut() {
    return BlockGrid.of(
        new GridBounds(new BlockPos(0, 0, 0), 64, 32, 64),
        (x, y, z) -> y < 3 && (x < 30 || x > 33) ? Block.SOLID : Block.AIR);
  }

  @Test
  void stopsAtTheGoalAndOtherwiseSpeaksForEverybodyThere() {
    var ground = cut();
    var flood = new Flood(ground.now());
    var feet = new Vec3(5.5, 3, 5.5);
    var found = flood.from(ground.now(), ask(feet, 0, Goal.at(new BlockPos(20, 3, 20))));
    assertThat(found.met()).isTrue();
    assertThat(found.count()).isLessThan(30 * 64);
    assertThat(found.speaksFor(feet, 0)).as("it did not look everywhere").isFalse();

    var over = Goal.at(new BlockPos(50, 3, 20));
    var cutOff = flood.from(ground.now(), ask(feet, 2, over));
    assertThat(cutOff.met()).isFalse();
    assertThat(cutOff.count()).isEqualTo(30 * 64);
    assertThat(cutOff.leadsTo(over)).isFalse();
    assertThat(cutOff.leadsTo(Goal.at(new BlockPos(29, 3, 63)))).isTrue();
    assertThat(cutOff.speaksFor(new Vec3(25.5, 3, 60.5), 2)).isTrue();
    assertThat(cutOff.speaksFor(new Vec3(25.5, 3, 60.5), 3)).as("it can fall further").isFalse();
    assertThat(cutOff.speaksFor(new Vec3(50.5, 3, 20.5), 0)).as("over there").isFalse();
  }

  @Test
  void holdsUntilABlockNearItChanges() {
    var ground = cut();
    var reach =
        new Flood(ground.now())
            .from(ground.now(), ask(new Vec3(5.5, 3, 5.5), 0, Goal.at(new BlockPos(50, 3, 20))));
    ground.set(new BlockPos(60, 2, 60), Block.AIR);
    assertThat(reach.holds(ground.publish())).isTrue();
    ground.set(new BlockPos(32, 2, 60), Block.SOLID);
    assertThat(reach.holds(ground.publish())).isFalse();
  }

  /** A wall is no part of what the flood came to, only where it stopped. */
  @Test
  void aBreachInAWallItStoppedAtCounts() {
    var ground =
        BlockGrid.of(
            new GridBounds(new BlockPos(0, 0, 0), 64, 32, 64),
            (x, y, z) -> y < 3 || (x == 30 && y < 12) ? Block.SOLID : Block.AIR);
    var over = Goal.at(new BlockPos(50, 3, 20));
    var flood = new Flood(ground.now());
    var shut = flood.from(ground.now(), ask(new Vec3(5.5, 3, 5.5), 0, over));
    assertThat(shut.met()).isFalse();
    assertThat(shut.contains(30, 3, 40)).isFalse();

    ground.set(new BlockPos(30, 3, 40), Block.AIR);
    var low = ground.publish();
    assertThat(flood.again(shut, low, over, 100).orElseThrow().count())
        .as("one block high")
        .isEqualTo(shut.count());

    ground.set(new BlockPos(30, 4, 40), Block.AIR);
    var open = ground.publish();
    assertThat(shut.holds(open)).isFalse();
    assertThat(flood.again(shut, open, over, 10_000)).as("it leads to the goal").isEmpty();
    assertThat(flood.again(shut, open, NOWHERE, 100)).as("that is too much new").isEmpty();
    assertThat(flood.looked()).as("old and new together").isLessThan(100 + 10);
    var all = flood.again(shut, open, NOWHERE, 10_000).orElseThrow();
    assertThat(all.leadsTo(over)).isTrue();
    assertThat(shut.leadsTo(over)).as("the old answer is as it was").isFalse();
  }

  /** How high the ground is this side of x = 30 and that, and how wide a gap is between them. */
  private record Levels(int near, int far, int gap) {}

  /**
   * Blocks that open a way from one level to the other.
   *
   * @param from one end of them
   * @param to the other
   * @param becomes what they become
   */
  private record Opening(Levels levels, BlockPos from, BlockPos to, Block becomes) {

    private BlockGrid ground() {
      return BlockGrid.of(
          new GridBounds(new BlockPos(0, 0, 0), 64, 32, 64),
          (x, y, z) -> y < height(x) ? Block.SOLID : Block.AIR);
    }

    private int height(int x) {
      if (x < 30) return levels.near();
      return x < 30 + levels.gap() ? 0 : levels.far();
    }
  }

  private static List<Opening> openings() {
    var ledge = new BlockPos(29, 3, 40);
    var stump = new BlockPos(30, 3, 40);
    return List.of(
        // A step up a ledge.
        new Opening(new Levels(3, 5, 0), ledge, ledge, Block.SOLID),
        // A run-up as high as the far side of a gap.
        new Opening(new Levels(3, 4, 3), ledge.offset(-3, 0, 0), ledge, Block.SOLID),
        // A ledge broken down.
        new Opening(new Levels(3, 5, 0), stump.up(), stump.up(), Block.AIR),
        // A landing halfway down a drop.
        new Opening(new Levels(12, 3, 0), stump, stump.offset(0, 3, 0), Block.SOLID));
  }

  @MethodSource("openings")
  @ParameterizedTest
  void anythingThatOpensAWayEndsTheAnswer(Opening opening) {
    var ground = opening.ground();
    var over = Goal.at(new BlockPos(50, opening.levels().far(), 20));
    var flood = new Flood(ground.now());
    var asked = ask(new Vec3(5.5, opening.levels().near(), 5.5), 4, over);
    var shut = flood.from(ground.now(), asked);
    assertThat(shut.met()).isFalse();
    Boxes.fill(ground, opening.from(), opening.to(), opening.becomes());
    var now = ground.publish();
    assertThat(flood.from(now, asked).met()).as("there is a way").isTrue();
    assertThat(shut.holds(now)).isFalse();
    assertThat(flood.again(shut, now, over, 10_000)).isEmpty();
  }

  /** It may keep what can no longer be got to, but never misses what can. */
  @ParameterizedTest
  @EnumSource(RandomWorlds.Style.class)
  void mendingAnAnswerMissesNothingThatAFreshOneFinds(RandomWorlds.Style style) {
    var opened = 0;
    for (var seed = 0; seed < 150; seed++) opened += mend(style, new SplittableRandom(7000 + seed));
    assertThat(opened).as("changes that opened something").isGreaterThan(10);
  }

  /** Changes one world a few times; returns how many of them added to what was known. */
  private static int mend(RandomWorlds.Style style, SplittableRandom random) {
    var world = RandomWorlds.world(style, random);
    var graph = RandomWorlds.graph(world);
    if (graph.nodeCount() == 0) return 0;
    var ground = grid(world);
    var flood = new Flood(ground.now());
    var ask = ask(graph.feet(random.nextInt(graph.nodeCount())), 2, NOWHERE);
    var mended = flood.from(ground.now(), ask);
    var opened = 0;
    for (var change = 0; change < 4; change++) {
      var before = mended;
      for (var block = 0; block < 3; block++)
        ground.set(
            anywhere(ground.bounds(), random), random.nextBoolean() ? Block.AIR : Block.SOLID);
      var now = ground.publish();
      mended = flood.again(before, now, NOWHERE, Integer.MAX_VALUE / 2).orElseThrow();
      // Who has lost the ground underfoot starts from somewhere else.
      if (!mended.speaksFor(ask.journey().from(), 0)) return opened;
      if (mended.count() > before.count()) opened++;
      assertNothingMissed(now, flood.from(now, ask), mended, style.name());
    }
    return opened;
  }

  private static void assertNothingMissed(
      BlockView ground, Reach fresh, Reach mended, String where) {
    var low = ground.bounds().origin();
    for (var x = 0; x < ground.bounds().sizeX(); x++)
      for (var y = 0; y < ground.bounds().sizeY(); y++)
        for (var z = 0; z < ground.bounds().sizeZ(); z++) {
          var cell = low.offset(x, y, z);
          var least = fresh.harm(cell);
          if (least.isEmpty()) continue;
          assertThat(mended.harm(cell).orElse(Integer.MAX_VALUE))
              .as("%s: %s", where, cell)
              .isLessThanOrEqualTo(least.orElseThrow());
        }
  }

  private static BlockPos anywhere(GridBounds bounds, SplittableRandom random) {
    return bounds
        .origin()
        .offset(
            random.nextInt(bounds.sizeX()),
            random.nextInt(bounds.sizeY()),
            random.nextInt(bounds.sizeZ()));
  }

  private static BlockView view(TestBlocks world) {
    return grid(world).now();
  }

  private static BlockGrid grid(TestBlocks world) {
    return BlockGrid.of(
        world.bounds(),
        (x, y, z) ->
            new Block(
                world.shape(x, y, z),
                world.blocksSight(x, y, z),
                world.slowsMovement(x, y, z),
                world.halfStepQuarters(x, y, z)));
  }

  private static int[] least(NavGraph graph, int from, int most) {
    var least = new int[graph.nodeCount()];
    Arrays.fill(least, Integer.MAX_VALUE);
    least[from] = 0;
    for (var changed = true; changed; ) {
      changed = false;
      for (var node = 0; node < graph.nodeCount(); node++) {
        if (least[node] == Integer.MAX_VALUE) continue;
        for (var edge = graph.edgeStart(node); edge < graph.edgeEnd(node); edge++) {
          var harm = least[node] + graph.edgeDamage(edge);
          var to = graph.edgeTarget(edge);
          if (harm > most || harm >= least[to] || graph.unheldClimbDiagonal(edge)) continue;
          least[to] = harm;
          changed = true;
        }
      }
    }
    return least;
  }

  /** Which finds nothing here, but has to be done for every cell of it. */
  @Test
  void lookingForLeapsIsDoneAPartAtATimeAsWell() {
    var ground = cut();
    var flood = new Flood(ground.now());
    var over = Goal.at(new BlockPos(50, 3, 20));
    flood.start(ground.now(), ask(new Vec3(5.5, 3, 5.5), 0, over));
    for (var whole = false; !whole; ) {
      var before = flood.leapt();
      whole = flood.goOn(100);
      assertThat(flood.leapt() - before).isLessThanOrEqualTo(100);
    }
    assertThat(flood.leapt()).isEqualTo(30 * 64);
  }

  @Test
  void mendingStopsWhereTooMuchHasChanged() {
    var ground = cut();
    var flood = new Flood(ground.now());
    var over = Goal.at(new BlockPos(50, 3, 20));
    var reach = flood.from(ground.now(), ask(new Vec3(5.5, 3, 5.5), 0, over));
    Boxes.fill(ground, new BlockPos(0, 2, 20), new BlockPos(29, 2, 40), Block.AIR);
    var now = ground.publish();
    assertThat(flood.again(reach, now, NOWHERE, 300)).isEmpty();
    assertThat(flood.looked()).isLessThanOrEqualTo(300);
    assertThat(flood.again(reach, now, NOWHERE, 5000)).isPresent();
  }
}
