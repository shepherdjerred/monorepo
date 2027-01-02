package com.shepherdjerred.thestorm.sndbots.domain.perception;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.BLUE;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.levers;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.List;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

/** Sight where the ground changes, beside sight on the map as it was baked. */
final class LivingSightTest {

  private static final NavArtifact NAV = SyntheticMap.bake();

  private final BlockGrid ground =
      BlockGrid.of(
          NAV.grid().bounds(),
          (x, y, z) -> NAV.grid().blocks(x, y, z, VoxelGrid.Layer.SIGHT) ? Block.SOLID : Block.AIR);
  private final Perception baked =
      new Perception(new SenseContext(NAV.grid(), NAV.graph(), NAV.regions(), levers(0.8)));
  private final CombatantView self =
      combatant(1, RED, new Vec3(10.5, 1, 5.5)).withFacing(new Facing(-90, 0));
  private final CombatantView near = combatant(2, BLUE, new Vec3(14.5, 1, 5.5));
  private final CombatantView beyondTheWall = combatant(3, BLUE, new Vec3(22.5, 1, 5.5));

  private boolean sees(Perception perception, CombatantView enemy) {
    var snapshot =
        new WorldSnapshot(
            10,
            MatchPhase.LIVE,
            List.of(self, enemy),
            List.of(),
            PoisonView.NONE,
            "synthetic",
            List.of(),
            List.of(),
            List.of(),
            List.of(),
            List.of());
    return perception
        .perceive(PerceptionState.EMPTY, self, snapshot, new SplittableRandom(1))
        .sees(enemy.id());
  }

  private boolean seesNow(CombatantView enemy) {
    return sees(baked.over(ground.publish()), enemy);
  }

  @Test
  void untouchedGroundLooksAsItWasBaked() {
    assertThat(seesNow(near)).isTrue();
    assertThat(seesNow(beyondTheWall)).isFalse();
  }

  @Test
  void aWallBlownAwayHidesNobody() {
    for (var x = 11; x < 22; x++)
      for (var y = 1; y < 4; y++) ground.set(new BlockPos(x, y, 5), Block.AIR);
    assertThat(seesNow(beyondTheWall)).isTrue();
    assertThat(sees(baked, beyondTheWall)).as("on the baked map").isFalse();
  }

  @Test
  void aNewWallHidesWhoeverIsBehindIt() {
    for (var z = 3; z < 9; z++)
      for (var y = 1; y < 4; y++) ground.set(new BlockPos(12, y, z), Block.SOLID);
    assertThat(seesNow(near)).isFalse();
    assertThat(sees(baked, near)).as("on the baked map").isTrue();
  }
}
