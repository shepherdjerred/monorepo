package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.levers;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** Walking straight at an enemy where the ground changes, beside the map as it was baked. */
final class MeleeApproachTest {

  private static final NavArtifact NAV = SyntheticMap.bake();
  private static final Vec3 HERE = new Vec3(5.5, 1, 5.5);
  private static final Vec3 THERE = new Vec3(12.5, 1, 5.5);

  private final BlockGrid ground =
      BlockGrid.of(
          NAV.grid().bounds(),
          (x, y, z) ->
              NAV.grid().blocks(x, y, z, VoxelGrid.Layer.MOVEMENT) ? Block.SOLID : Block.AIR);
  private final TacticsContext baked =
      new TacticsContext(
          NAV,
          levers(1),
          new Style(0.5, 0.5, 0.5, 0.5),
          Kit.TROOPER,
          Archetype.TACTICIAN,
          Set.of(),
          1,
          null);

  private static boolean needsRoute(TacticsContext context, Vec3 from, Vec3 to) {
    return MeleeApproach.needsRoute(context, combatant(1, RED, from), to);
  }

  private void fill(BlockPos low, BlockPos high, Block block) {
    for (var x = low.x(); x <= high.x(); x++)
      for (var y = low.y(); y <= high.y(); y++)
        for (var z = low.z(); z <= high.z(); z++) ground.set(new BlockPos(x, y, z), block);
  }

  private TacticsContext now() {
    return baked.over(ground.publish());
  }

  @Test
  void openGroundIsCrossedStraight() {
    assertThat(needsRoute(baked, HERE, THERE)).isFalse();
    assertThat(needsRoute(now(), HERE, THERE)).isFalse();
  }

  @Test
  void aCraterBetweenThemIsWalkedRound() {
    fill(new BlockPos(8, 0, 4), new BlockPos(9, 0, 6), Block.AIR);
    assertThat(needsRoute(now(), HERE, THERE)).isTrue();
    assertThat(needsRoute(baked, HERE, THERE)).as("on the baked map").isFalse();
  }

  @Test
  void aNewWallBetweenThemIsWalkedRound() {
    fill(new BlockPos(9, 1, 3), new BlockPos(9, 2, 8), Block.SOLID);
    assertThat(needsRoute(now(), HERE, THERE)).isTrue();
  }

  @Test
  void aWallBlownAwayIsNot() {
    var from = new Vec3(15.5, 1, 20.5);
    var to = new Vec3(17.5, 1, 20.5);
    assertThat(needsRoute(now(), from, to)).isTrue();
    fill(new BlockPos(16, 1, 19), new BlockPos(16, 3, 21), Block.AIR);
    assertThat(needsRoute(now(), from, to)).isFalse();
    assertThat(needsRoute(baked, from, to)).as("on the baked map").isTrue();
  }

  @Test
  void rubbleTheMapKnowsNothingOfIsGroundToFightOn() {
    fill(new BlockPos(3, 1, 4), new BlockPos(14, 1, 6), Block.SOLID);
    var up = new Vec3(0, 1, 0);
    assertThat(needsRoute(now(), HERE.plus(up), THERE.plus(up))).isFalse();
    assertThat(needsRoute(baked, HERE.plus(up), THERE.plus(up))).as("on the baked map").isTrue();
  }

  @Test
  void scratchSpaceDoesNotBringTheOldGroundBack() {
    var now = now();
    assertThat(now.withWorkspace(NAV.graph().workspace()).ground()).isSameAs(now.ground());
  }
}
