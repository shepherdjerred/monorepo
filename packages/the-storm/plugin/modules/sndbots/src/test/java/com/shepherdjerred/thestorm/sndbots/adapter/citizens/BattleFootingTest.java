package com.shepherdjerred.thestorm.sndbots.adapter.citizens;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.adapter.paper.Grounding;
import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementSafety;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import java.util.Optional;
import org.bukkit.Material;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

/** Steps off the last of a block's edge: the rims that blasts leave. */
final class BattleFootingTest {
  /** With under a centimetre of its foot on the block. */
  private static final Vec3 RIM = new Vec3(2.295, 3, 2.5);

  private static final MovementSafety.Request BACK =
      new MovementSafety.Request(RIM, new Vec3(1.5, 3, 2.5), Hop.WALK);

  private MovementWorldMock world;

  @BeforeEach
  void setUp() {
    var server = MockBukkit.mock();
    world = new MovementWorldMock();
    server.addWorld(world);
    world.loadChunk(0, 0);
    world.getBlockAt(1, 2, 2).setType(Material.STONE);
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void aBodyInABattleCanStepBackOntoTheBlock() {
    var ground = resting(Grounding.FOOTPRINT);
    assertThat(MovementSafety.choose(ground, BACK).reason()).isEqualTo(MovementSafety.Reason.CLEAR);
    assertThat(ground.grounded(new Vec3(2.31, 3, 2.5))).as("clear of the block").isFalse();
  }

  @Test
  void aBodyInABombMatchIsRefusedAsBefore() {
    assertThat(MovementSafety.choose(resting(Grounding.CENTRE), BACK).reason())
        .isEqualTo(MovementSafety.Reason.BLOCKED);
  }

  private MovementTerrain resting(Grounding grounding) {
    return new MovementTerrain(
        world,
        Optional.of(new GridBounds(new BlockPos(0, 0, 0), 5, 8, 5)),
        world::collides,
        new MovementTerrain.Body(true, Optional.of(RIM), grounding));
  }
}
