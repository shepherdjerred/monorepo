package com.shepherdjerred.thestorm.sndbots.domain.reflex;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.levers;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.world.BodyCommand;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Stance;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.BitSet;
import java.util.List;
import java.util.Optional;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

/** How a body gets out of tight spots on ground read as it is now, and only there. */
final class LiveFootworkTest {
  private static final long NOW = 100;
  private static final GridBounds BOUNDS = new GridBounds(new BlockPos(0, 0, 0), 12, 8, 12);

  /** Pressed into the corner of a pit one block wide, its step out across that corner. */
  private static final Vec3 CORNER = new Vec3(5.64, 1, 5.36);

  private static final Waypoint OUT = new Waypoint(new Vec3(6.5, 2, 4.5), Hop.JUMP);

  /** Solid up to y=1, with a pit at (5, 5) and a trench one wide east of (5, 8). */
  private static boolean solid(int x, int y, int z) {
    return y < 1 || (y == 1 && !(x == 5 && z == 5) && !(z == 8 && x >= 5));
  }

  private static CellGrid live() {
    return BlockGrid.of(BOUNDS, (x, y, z) -> solid(x, y, z) ? Block.SOLID : Block.AIR).publish();
  }

  private static CellGrid baked() {
    var cells = new BitSet();
    for (var n = 0; n < BOUNDS.volume(); n++) {
      var cell = BOUNDS.cell(n);
      cells.set(n, solid(cell.x(), cell.y(), cell.z()));
    }
    return new VoxelGrid(BOUNDS, cells, cells, cells);
  }

  private static CombatantView halted(Vec3 at) {
    return combatant(1, RED, at).withMotion(true, true);
  }

  private static List<BodyCommand> walk(
      CellGrid grid, CombatantView self, Waypoint next, long ago) {
    var decision =
        new Decision(
            new CombatantId(1),
            Option.HUNT,
            Optional.empty(),
            List.of(next),
            Stance.AGGRESSIVE,
            Optional.empty(),
            Optional.empty(),
            Optional.empty(),
            "walk",
            NOW,
            0,
            Optional.empty());
    var world =
        new WorldSnapshot(
            NOW,
            MatchPhase.LIVE,
            List.of(self),
            List.of(),
            PoisonView.NONE,
            "pit",
            List.of(),
            List.of(),
            List.of(),
            List.of(),
            List.of());
    return Reflex.tick(
            ReflexState.initial(Facing.SOUTH).withPath(0, NOW).withLastJump(NOW - ago),
            new ReflexInput(
                self, world, decision, Optional.empty(), 0, List.of(), Optional.empty()),
            new ReflexContext(grid, levers(0.65), Loadout.standard(Kit.TROOPER)),
            new SplittableRandom(5))
        .commands();
  }

  @Test
  void aBodyHaltedInAPitJumpsAcrossItsCornerWithoutWaiting() {
    assertThat(walk(live(), halted(CORNER), OUT, 3)).contains(new BodyCommand.Jump());
    assertThat(walk(live(), halted(CORNER), OUT, 50)).contains(new BodyCommand.Jump());
  }

  @Test
  void aMovingBodyStillWaitsBetweenJumps() {
    var moving = halted(CORNER).withVel(new Vec3(0.1, 0, 0));
    assertThat(walk(live(), moving, OUT, 3)).doesNotContain(new BodyCommand.Jump());
  }

  @Test
  void onABakedMapTheJumpKeepsItsOldReachAndCooldown() {
    assertThat(walk(baked(), halted(CORNER), OUT, 50)).doesNotContain(new BodyCommand.Jump());
    var near = halted(new Vec3(5.64, 1, 4.9));
    assertThat(walk(baked(), near, OUT, 3)).doesNotContain(new BodyCommand.Jump());
    assertThat(walk(baked(), near, OUT, 50)).contains(new BodyCommand.Jump());
  }

  @Test
  void aBodyCaughtOnTheSideOfAGapFirstLinesUpWithIt() {
    var caught = halted(new Vec3(5.5, 1, 8.25));
    var along = new Waypoint(new Vec3(6.5, 1, 8.5), Hop.WALK);
    assertThat(steer(walk(live(), caught, along, 50))).isEqualTo(new Vec3(5.5, 1, 8.5));
    assertThat(steer(walk(baked(), caught, along, 50))).isEqualTo(along.pos());
  }

  private static Vec3 steer(List<BodyCommand> commands) {
    return commands.stream()
        .filter(BodyCommand.MoveToward.class::isInstance)
        .map(BodyCommand.MoveToward.class::cast)
        .findFirst()
        .orElseThrow()
        .waypoint();
  }
}
