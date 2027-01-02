package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.map.VoxelGrid;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.record.DecisionTrace;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Situation;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.TacticsState;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Thought;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.team.Slot;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotKind;
import com.shepherdjerred.thestorm.sndbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamNote;
import com.shepherdjerred.thestorm.sndbots.domain.team.TeamPlan;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** Where a bot goes when it is sent somewhere that cannot be walked to. */
final class PilotsTest {
  private static final NavArtifact NAV = SyntheticMap.bake();
  private static final Vec3 HERE = new Vec3(5.5, 1, 9.5);
  private static final Vec3 POST = new Vec3(5.5, 1, 25.5);
  private static final Vec3 ENEMY = new Vec3(26.5, 1, 6.5);

  private final BlockGrid ground =
      BlockGrid.of(
          NAV.grid().bounds(),
          (x, y, z) ->
              NAV.grid().blocks(x, y, z, VoxelGrid.Layer.MOVEMENT) ? Block.SOLID : Block.AIR);
  private final Pilots pilots =
      new Pilots(ground::publish, new Surveyed.Chart(NAV.graph(), 0), bot -> Optional.empty());
  private long tick;

  /** Walls or opens all four sides about {@code middle}, too high to jump. */
  private void box(Vec3 middle, Block block) {
    var at = BlockPos.of(middle);
    for (var dx = -2; dx <= 2; dx++)
      for (var dz = -2; dz <= 2; dz++)
        for (var dy = 0; dy < 4; dy++)
          if (Math.max(Math.abs(dx), Math.abs(dz)) == 2) ground.set(at.offset(dx, dy, dz), block);
  }

  private static Blackboard board(Vec3 post) {
    var id = combatant(1, RED, HERE).id();
    var slot =
        new Slot("post", SlotKind.FLANK, Role.ROTATE, post, post, -1, -1, Optional.empty(), 0);
    var none = TeamPlan.NONE;
    var plan =
        new TeamPlan(
            none.strategy(),
            none.home(),
            none.objective(),
            none.lanes(),
            none.push(),
            List.of(slot),
            Map.of(id, slot.key()),
            1,
            none.groups(),
            none.pushedTick(),
            none.posture(),
            Set.of());
    return Blackboard.open(RED, Strategy.RUSH).withPlan(plan, 1);
  }

  /** Where the way ends that a bot with its post at {@code post} takes when sent to an end. */
  private Vec3 ends(Vec3 end, Vec3 post) {
    tick += 5;
    var self = combatant(1, RED, HERE);
    var snapshot =
        new WorldSnapshot(
            tick,
            MatchPhase.LIVE,
            List.of(self),
            List.of(),
            PoisonView.NONE,
            NAV.mapId(),
            List.of(),
            List.of(),
            List.of(),
            List.of(),
            List.of());
    var seen = new Percept(PerceptionState.EMPTY, List.of(), tick);
    var situation = new Situation(self, snapshot, seen, board(post), Role.ROTATE);
    var decision = Decision.idle(self.id(), tick, 0).going(List.of(new Waypoint(end, Hop.WALK)));
    var movement =
        new DecisionTrace.Movement(HERE, 0, true, Optional.empty(), DecisionTrace.Recovery.NONE);
    var trace =
        new DecisionTrace(self.id(), tick, List.of(), List.of(), decision.option(), 1, 0, movement);
    var thought = new Thought(TacticsState.fresh(0), decision, trace, TeamNote.NONE);
    return pilots.lead(thought, situation).decision().waypoints().getLast().pos();
  }

  @Test
  void aGoalThatCanBeWalkedToIsGoneTo() {
    assertThat(ends(ENEMY, POST)).isEqualTo(ENEMY);
  }

  @Test
  void oneThatCannotSendsItToItsPostAndItDoesNotTurnBackEveryThought() {
    box(ENEMY, Block.SOLID);
    for (var thought = 0; thought < 60; thought++)
      assertThat(ends(ENEMY, POST)).as("thought %d", thought).isEqualTo(POST);
  }

  @Test
  void itGoesAfterAllOnceTheGroundBetweenHasOpened() {
    box(ENEMY, Block.SOLID);
    assertThat(ends(ENEMY, POST)).isEqualTo(POST);
    box(ENEMY, Block.AIR);
    var end = POST;
    for (var thought = 0; thought < 5; thought++) end = ends(ENEMY, POST);
    assertThat(end).isEqualTo(ENEMY);
  }

  /** An enemy at a door is in and out of reach all the time. */
  @Test
  void itDoesNotSetOffEachTimeAGoalIsBackInReachForAMoment() {
    box(ENEMY, Block.SOLID);
    var outside = ENEMY.plus(-5, 0, 0);
    assertThat(ends(ENEMY, POST)).isEqualTo(POST);
    for (var thought = 0; thought < 96; thought++) {
      var end = thought / 12 % 2 == 0 ? outside : ENEMY;
      assertThat(ends(end, POST)).as("thought %d", thought).isEqualTo(POST);
    }
  }

  /** Whoever it is after in there may be sought all over the place once it is open. */
  @Test
  void itSetsOffAtOnceForAnotherGoalNearIfTheGroundThereHasChanged() {
    box(ENEMY, Block.SOLID);
    assertThat(ends(ENEMY, POST)).isEqualTo(POST);
    box(ENEMY, Block.AIR);
    var near = ENEMY.plus(-3, 0, 0);
    var end = POST;
    for (var thought = 0; thought < 5; thought++) end = ends(near, POST);
    assertThat(end).isEqualTo(near);
  }

  @Test
  void itSetsOffForAGoalThatStaysInReach() {
    box(ENEMY, Block.SOLID);
    var outside = ENEMY.plus(-5, 0, 0);
    assertThat(ends(ENEMY, POST)).isEqualTo(POST);
    for (var waited = 5; waited < Doubt.TICKS; waited += 5)
      assertThat(ends(outside, POST)).as("after %d ticks", waited).isEqualTo(POST);
    var end = POST;
    for (var thought = 0; thought < 5; thought++) end = ends(outside, POST);
    assertThat(end).isEqualTo(outside);
  }

  @Test
  void aPostThatCannotBeWalkedToIsWaitedFor() {
    box(POST, Block.SOLID);
    assertThat(ends(POST, POST).distance(POST)).isBetween(1.0, 6.0);
  }
}
