package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.RandomWorlds;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import java.util.List;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/** Digging, bridging and pillaring: what it takes, and what it must never do. */
final class WorkTest {
  private static final BlockPos START = new BlockPos(4, 5, 8);

  private static LivePath go(TestBlocks world, Tools tools, BlockPos to) {
    return new LocalSearch(world)
        .find(
            world, SearchRequest.of(START.feet(), Goal.at(to)).with(Abilities.ON_FOOT.with(tools)));
  }

  private static List<Labour> labour(LivePath path) {
    return path.steps().stream().flatMap(step -> step.labour().stream()).toList();
  }

  private static LivePath carriedOut(TestBlocks world, Tools tools, BlockPos to) {
    var path = go(world, tools, to);
    assertThat(path.complete()).as("%s", path).isTrue();
    Replay.carryOut(world, tools, START, path);
    return path;
  }

  /** Solid rock with a two-high hole at the start. */
  private static TestBlocks sealed() {
    return TestBlocks.ground(20, 16, 14)
        .set(START, BlockShape.PASSABLE)
        .set(START.up(), BlockShape.PASSABLE);
  }

  private static TestBlocks trench(int width, BlockShape floor) {
    var world = TestBlocks.ground(20, 12, 5);
    world.fill(new BlockPos(6, 0, 0), new BlockPos(5 + width, 4, 19), BlockShape.PASSABLE);
    return world.fill(new BlockPos(6, 0, 0), new BlockPos(5 + width, 0, 19), floor);
  }

  @Test
  void aBodySealedInStoneDigsALevelWayOut() {
    var world = sealed();
    assertThat(
            new LocalSearch(world)
                .find(world, SearchRequest.of(START.feet(), Goal.at(START.offset(5, 0, 0)))))
        .satisfies(path -> assertThat(path.outcome()).isEqualTo(LivePath.Outcome.NONE))
        .satisfies(path -> assertThat(path.effort().shutIn()).isTrue());
    var path = carriedOut(world, new Tools(8, 0), START.offset(5, 0, 0));
    assertThat(labour(path)).hasSize(10).allMatch(work -> work.kind() == Labour.Kind.BREAK);
    assertThat(path.ticks())
        .isCloseTo(5 * 4.6511627 + 80, org.assertj.core.data.Offset.offset(0.01));
  }

  @Test
  void itDigsAStairUpAndAStairDown() {
    carriedOut(sealed(), new Tools(8, 0), START.offset(4, 4, 0));
    carriedOut(sealed(), new Tools(8, 0), START.offset(4, -3, 0));
    carriedOut(sealed(), new Tools(8, 0), START.offset(0, -3, 0));
  }

  @Test
  void aPitThreeDeepIsPillaredOutOf() {
    var world =
        TestBlocks.ground(20, 16, 8).fill(START, START.offset(0, 2, 0), BlockShape.PASSABLE);
    var tools = new Tools(400, 16);
    var path = carriedOut(world, tools, START.offset(3, 3, 0));
    assertThat(labour(path))
        .hasSizeLessThanOrEqualTo(3)
        .allMatch(work -> work.kind() == Labour.Kind.PLACE);
    assertThat(path.ticks()).as("ten seconds").isLessThan(200);
  }

  @Test
  void aTrenchFourWideIsBridgedAndOneTooManyForItsBlocksIsNot() {
    var hazard = trench(4, BlockShape.HAZARD);
    var path = carriedOut(hazard, new Tools(BlockWork.UNBREAKABLE, 16), START.offset(8, 0, 0));
    assertThat(labour(path)).isNotEmpty().allMatch(work -> work.kind() == Labour.Kind.PLACE);
    assertThat(path.ticks()).as("twenty seconds").isLessThan(400);
    var wide = trench(8, BlockShape.HAZARD);
    assertThat(go(wide, new Tools(BlockWork.UNBREAKABLE, 2), START.offset(12, 0, 0)).complete())
        .isFalse();
  }

  @Test
  void aWayRoundThatIsQuickerIsWalked() {
    var world =
        TestBlocks.ground(20, 12, 5)
            .fill(new BlockPos(7, 5, 5), new BlockPos(7, 8, 11), BlockShape.FULL);
    var path = go(world, new Tools(30, 16), START.offset(6, 0, 0));
    assertThat(path.complete()).isTrue();
    assertThat(path.labours()).isFalse();
  }

  @Test
  void blocksTheCallerKeepsAreLeftAlone() {
    var world = sealed();
    var tools = new Tools(8, 0);
    tools.kept.add(START.offset(1, 0, 0));
    tools.kept.add(START.offset(1, 1, 0));
    var path = carriedOut(world, tools, START.offset(3, 0, 0));
    assertThat(labour(path)).extracting(Labour::cell).doesNotContainAnyElementsOf(tools.kept);
  }

  @Test
  void waterIsNeverLetIn() {
    var world = sealed();
    world.fill(START.offset(2, 2, -3), START.offset(2, 2, 3), BlockShape.LIQUID);
    var path = carriedOut(world, new Tools(8, 0), START.offset(4, 0, 0));
    assertThat(labour(path)).extracting(Labour::cell).doesNotContain(START.offset(2, 1, 0));
  }

  @EnumSource(names = {"FULL", "STAIRS", "SLAB_TOP", "FENCE", "PANE"})
  @ParameterizedTest
  void aBlockWithWaterInItIsLeftAloneAndSoIsOneBesideIt(BlockShape shape) {
    var ahead = START.offset(2, 1, 0);
    assertThat(labour(carriedOut(holding(shape, ahead), new Tools(8, 0), START.offset(4, 0, 0))))
        .as("dry")
        .extracting(Labour::cell)
        .contains(ahead);
    var within = holding(shape, ahead).soak(ahead);
    assertThat(labour(carriedOut(within, new Tools(8, 0), START.offset(4, 0, 0))))
        .as("water in it")
        .extracting(Labour::cell)
        .doesNotContain(ahead, ahead.offset(-1, 0, 0), ahead.offset(1, 0, 0), ahead.down());
    for (var beside : List.of(ahead.up(), ahead.offset(0, 0, 1), ahead.offset(0, 0, -1))) {
      var world = holding(shape, beside).soak(beside);
      assertThat(labour(carriedOut(world, new Tools(8, 0), START.offset(4, 0, 0))))
          .as("water in %s", beside)
          .extracting(Labour::cell)
          .doesNotContain(ahead, beside);
    }
  }

  private static TestBlocks holding(BlockShape shape, BlockPos cell) {
    return sealed().set(cell, shape);
  }

  @Test
  void sandThatDropsInIsDugTooAndNeverOntoTheBody() {
    var world = sealed();
    var tools = new Tools(8, 0);
    for (var z = -4; z <= 4; z++)
      for (var y = 2; y <= 4; y++) tools.sand(world, START.offset(2, y, z));
    var path = carriedOut(world, tools, START.offset(3, 0, 0));
    assertThat(labour(path)).as("six blocks and three of sand").hasSize(9);
    var under = sealed();
    var above = new Tools(8, 16).sand(under, START.offset(0, 2, 0));
    carriedOut(under, above, START.offset(3, 3, 0));
  }

  /** A friend may have dug it, or the body itself before it ran out of blocks. */
  @Test
  void workAlreadyDoneTakesNoTools() {
    var world = TestBlocks.ground(20, 20, START.y());
    world.fill(new BlockPos(8, START.y(), 0), new BlockPos(8, 19, 19), BlockShape.FULL);
    var path = go(world, new Tools(1, 0), new BlockPos(12, START.y(), 8));
    assertThat(path.labours()).isTrue();
    var ahead = new ShortRange.Ahead(START, path.steps(), path.steps().size(), Abilities.ON_FOOT);
    assertThat(new LocalSearch(world).recheck(world, ahead).verdict())
        .isEqualTo(Recheck.Verdict.BLOCKED);
    for (var labour : labour(path)) world.set(labour.cell(), BlockShape.PASSABLE);
    assertThat(new LocalSearch(world).recheck(world, ahead).verdict())
        .isEqualTo(Recheck.Verdict.HOLDS);
  }

  @ParameterizedTest
  @EnumSource(RandomWorlds.Style.class)
  void everyPathFoundCanBeCarriedOut(RandomWorlds.Style style) {
    var worked = 0;
    for (var seed = 0; seed < 150; seed++) {
      var random = new SplittableRandom(seed);
      var world = RandomWorlds.world(style, random);
      var graph = RandomWorlds.graph(world);
      if (graph.nodeCount() == 0) continue;
      var tools = new Tools(1 + random.nextInt(30), random.nextInt(8));
      var bounds = world.bounds();
      for (var i = 0; i < 40; i++) {
        var cell = bounds.cell(random.nextInt(bounds.volume()));
        if (world.shape(cell) == BlockShape.FULL) tools.sand.add(cell);
        else if (random.nextInt(4) == 0) tools.bedrock.add(cell);
      }
      // Sand with nothing under it would not be there.
      tools.sand.removeIf(
          cell -> !bounds.contains(cell.down()) || !world.shape(cell.down()).blocksMovement());
      var from = graph.feet(random.nextInt(graph.nodeCount()));
      var path =
          new LocalSearch(world)
              .find(
                  world,
                  SearchRequest.of(from, Goal.at(bounds.cell(random.nextInt(bounds.volume()))))
                      .withBudget(400)
                      .with(Abilities.ON_FOOT.with(tools)));
      if (path.labours()) worked++;
      Replay.carryOut(world, tools, Starts.base(from), path);
    }
    assertThat(worked).as("paths with work in them").isGreaterThan(10);
  }
}
