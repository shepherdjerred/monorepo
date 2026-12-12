package com.shepherdjerred.thestorm.rwfbots.sim;

import static com.shepherdjerred.thestorm.rwfbots.domain.Fixtures.BLUE;
import static com.shepherdjerred.thestorm.rwfbots.domain.Fixtures.RED;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.rwfbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.rwfbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.rwfbots.domain.reflex.Reflex;
import com.shepherdjerred.thestorm.rwfbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.rwfbots.domain.world.Kit;
import java.util.Optional;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;

/** The guard must interrupt a real simulated fuse attempt, not merely choose a closer route. */
@Tag("simulation")
final class NukeInterruptionTest {
  @Test
  void aLongbowGuardStopsAStationaryEnemyDefusingItsNuke() {
    var world = new SimWorld(Arenas.SYNTHETIC, 7);
    world.combat = SimWorld.Combat.RWF;
    world.setStrategy(RED, Strategy.HUNT);
    world.setStrategy(BLUE, Strategy.HUNT);
    var guard = world.addBot(new SimWorld.Spawn(1, RED, Kit.LONGBOW, new Vec3(2.5, 1, 10.5)), 1);
    var worker =
        world.addScripted(new SimWorld.Spawn(2, BLUE, Kit.TROOPER, new Vec3(13.5, 1, 10.5)));
    var nuke = world.addNuke(0, new BlockPos(14, 1, 10));
    nuke.armedBy = Optional.of(RED);
    nuke.arm(0);
    for (var i = 0; i < 300 && worker.alive && nuke.phase != SimBomb.Phase.IDLE; i++) {
      if (worker.pos.plus(0, 1.62, 0).distance(nuke.pos) <= Reflex.BOMB_REACH)
        nuke.click(worker.id, BLUE, world.tick, true);
      world.step();
    }
    for (var i = 0; i <= SimBomb.RESET_GAP_TICKS; i++) world.step();
    assertThat(worker.lastHurt).as("the defuser was actually hit").isGreaterThanOrEqualTo(0);
    assertThat(nuke.phase)
        .as(
            "the nuke was not defused: tick=%s worker=%s health=%s guard=%s decisions=%s",
            world.tick,
            worker.pos,
            worker.health,
            guard.pos,
            guard.decisions.stream().map(d -> d.planLabel()).distinct().toList())
        .isIn(SimBomb.Phase.ARMED, SimBomb.Phase.DESTROYED);
    assertThat(nuke.firstClickTick).as("the enemy started the defuse").isGreaterThanOrEqualTo(0);
    assertThat(nuke.defusedAtTick).isEqualTo(-1);
    assertThat(guard.decisions)
        .anySatisfy(decision -> assertThat(decision.planLabel()).endsWith("-interrupt"));
  }
}
