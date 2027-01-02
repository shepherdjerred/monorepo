package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Optional;
import java.util.Random;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Health and blocks that a quick way spends must not hide a slower way that keeps them. */
final class AllowanceTest {
  private static final Pace ON_FOOT = new Pace(false, false, 0);

  private static Abilities hurt(int most) {
    return new Abilities(ON_FOOT, new Abilities.Injury(most, 0), Optional.empty());
  }

  private static LivePath find(TestBlocks world, BlockPos from, BlockPos to, Abilities able) {
    return new LocalSearch(world)
        .find(world, SearchRequest.of(from.feet(), Goal.at(to)).withBudget(1_000_000).with(able));
  }

  @Test
  void stairsAreTakenWhereAFallWouldLeaveTooLittleForTheNext() {
    // Two drops of five, two health each, and stairs beside the first alone.
    var world =
        TestBlocks.empty(40, 24, 20)
            .fill(new BlockPos(0, 14, 8), new BlockPos(6, 14, 8), BlockShape.FULL)
            .fill(new BlockPos(7, 9, 8), new BlockPos(14, 9, 8), BlockShape.FULL)
            .fill(new BlockPos(15, 4, 8), new BlockPos(22, 4, 8), BlockShape.FULL)
            .fill(new BlockPos(7, 9, 9), new BlockPos(8, 9, 9), BlockShape.FULL);
    for (var step = 0; step < 5; step++)
      world.set(new BlockPos(3 + step, 13 - step, 9), BlockShape.FULL);
    var from = new BlockPos(2, 15, 8);
    var to = new BlockPos(18, 5, 8);
    assertThat(find(world, from, to, hurt(2)).complete()).isTrue();
    assertThat(find(world, from, to, hurt(4)).ticks())
        .as("quicker when there is health for both")
        .isLessThan(find(world, from, to, hurt(2)).ticks());
    assertThat(find(world, from, to, hurt(0)).complete()).isFalse();
  }

  @Test
  void aBlockIsKeptForTheGapThatHasNoWayRound() {
    var world =
        TestBlocks.empty(40, 12, 40)
            .fill(new BlockPos(2, 5, 5), new BlockPos(8, 5, 5), BlockShape.FULL)
            .fill(new BlockPos(10, 5, 5), new BlockPos(16, 5, 5), BlockShape.FULL)
            .fill(new BlockPos(18, 5, 5), new BlockPos(24, 5, 5), BlockShape.FULL)
            .fill(new BlockPos(8, 5, 5), new BlockPos(8, 5, 12), BlockShape.FULL)
            .fill(new BlockPos(8, 5, 12), new BlockPos(10, 5, 12), BlockShape.FULL)
            .fill(new BlockPos(10, 5, 5), new BlockPos(10, 5, 12), BlockShape.FULL);
    var able = hurt(0).with(new Tools(BlockWork.UNBREAKABLE, 1));
    var path = find(world, new BlockPos(3, 6, 5), new BlockPos(22, 6, 5), able);
    assertThat(path.complete()).isTrue();
    assertThat(path.steps().stream().flatMap(step -> step.labour().stream()).map(Labour::cell))
        .containsExactly(new BlockPos(17, 5, 5));
  }

  private record At(BlockPos cell, int damage) {}

  /** Everywhere a body can get to by the movement rules, whatever it takes. */
  private static boolean reachable(TestBlocks world, BlockPos from, BlockPos to, int most) {
    var space = new Workspace(world);
    space.open(world, from);
    var seen = new HashSet<At>();
    var next = new ArrayDeque<At>();
    next.add(new At(from, 0));
    while (!next.isEmpty()) {
      var at = next.pop();
      if (at.cell().equals(to)) return true;
      if (!seen.add(at)) continue;
      var moves = space.rules.at(at.cell().x(), at.cell().y(), at.cell().z()).withoutLeaps();
      for (var move = 0; move < moves.count(); move++) {
        var damage = at.damage() + moves.damage(move);
        if (damage <= most)
          next.add(new At(new BlockPos(moves.x(move), moves.y(move), moves.z(move)), damage));
      }
    }
    return false;
  }

  @ParameterizedTest
  @ValueSource(ints = {0, 1, 3, 6})
  void aWayIsFoundWheneverThereIsOneAndShutInMeansThereIsNone(int most) {
    var found = 0;
    for (var seed = 0; seed < 400; seed++) {
      var random = new Random(seed);
      var world = TestBlocks.empty(12, 26, 12);
      var heights = new int[4][4];
      for (var x = 0; x < 4; x++)
        for (var z = 0; z < 4; z++) {
          heights[x][z] = 1 + random.nextInt(18);
          world.fill(
              new BlockPos(x * 3, 0, z * 3),
              new BlockPos(x * 3 + 2, heights[x][z], z * 3 + 2),
              BlockShape.FULL);
        }
      for (var stair = 0; stair < 40; stair++)
        world.set(
            new BlockPos(random.nextInt(12), 1 + random.nextInt(18), random.nextInt(12)),
            BlockShape.FULL);
      var from = new BlockPos(1, 23, 1);
      while (!world.shape(from.down()).blocksMovement()) from = from.down();
      var to = new BlockPos(10, 23, 10);
      while (!world.shape(to.down()).blocksMovement()) to = to.down();
      var path = find(world, from, to, hurt(most));
      var there = reachable(world, from, to, most);
      assertThat(path.complete()).as("world %d", seed).isEqualTo(there);
      assertThat(path.effort().shutIn()).as("shut in, world %d", seed).isEqualTo(!there);
      if (there) found++;
    }
    assertThat(found).as("worlds with a way").isBetween(1, 399);
  }
}
