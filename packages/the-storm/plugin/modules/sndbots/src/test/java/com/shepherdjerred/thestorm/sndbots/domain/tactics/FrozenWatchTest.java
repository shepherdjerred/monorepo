package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.BLUE;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombId;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombOwner;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombState;
import com.shepherdjerred.thestorm.sndbots.domain.world.BombView;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Decision;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class FrozenWatchTest {

  private static final Vec3 SPOT = new Vec3(10.5, 64, 10.5);
  private static final BombView BOMB =
      new BombView(
          new BombId(0), new BombOwner.Team(BLUE), new Vec3(13, 64.5, 10.5), new BombState.Idle());

  private static WorldSnapshot snapshot(long tick, CombatantView self) {
    return new WorldSnapshot(
        tick,
        MatchPhase.LIVE,
        List.of(self),
        List.of(BOMB),
        PoisonView.NONE,
        "test",
        List.of(),
        List.of(),
        List.of(),
        List.of(),
        List.of());
  }

  private static Decision routing(CombatantView self, long tick) {
    return Decision.idle(self.id(), tick, 0)
        .withWaypoints(List.of(new Waypoint(SPOT.plus(1, 0, 0), Hop.WALK)));
  }

  /** The ticks at which watching {@code self} follow {@code decision} for 400 ticks reports it. */
  private static List<Long> reports(CombatantView self, Decision decision) {
    var state = FrozenWatch.State.START;
    var reported = new ArrayList<Long>();
    for (var tick = 0L; tick < 400; tick++) {
      var step = FrozenWatch.observe(state, self, decision, snapshot(tick, self));
      state = step.state();
      if (step.frozen().isPresent()) reported.add(tick);
    }
    return reported;
  }

  @Test
  void aBotStandingStillWithSomewhereToGoIsFrozenAfterEightSecondsAndReportedEveryEight() {
    var self = combatant(1, RED, SPOT);
    assertThat(reports(self, routing(self, 0))).containsExactly(160L, 320L);
  }

  @Test
  void aBotHoldingWithNowhereToGoIsNotFrozen() {
    var self = combatant(1, RED, SPOT);
    assertThat(reports(self, Decision.idle(self.id(), 0, 0))).isEmpty();
  }

  @Test
  void aBotWorkingAFuseWithinReachIsNotFrozenThoughItsDecisionStillRoutes() {
    // The decision of a bot clicking a fuse still carries the route to the bomb's approach.
    var self = combatant(1, RED, SPOT);
    var arming =
        new Decision(
            self.id(),
            Option.ARM,
            Optional.empty(),
            List.of(new Waypoint(SPOT.plus(1, 0, 0), Hop.WALK)),
            com.shepherdjerred.thestorm.sndbots.domain.world.Stance.CAUTIOUS,
            Optional.of(BOMB.id()),
            Optional.empty(),
            Optional.empty(),
            "arm:route",
            0,
            0,
            Optional.empty());
    assertThat(reports(self, arming)).isEmpty();
    var outOfReach = self.withPos(SPOT.plus(-3, 0, 0));
    assertThat(reports(outOfReach, arming)).containsExactly(160L, 320L);
  }

  @Test
  void aBotThatTurnsOrMovesIsNotFrozen() {
    var self = combatant(1, RED, SPOT);
    var decision = routing(self, 0);
    var state = FrozenWatch.State.START;
    for (var tick = 0L; tick < 400; tick++) {
      var looking =
          self.withFacing(
              new com.shepherdjerred.thestorm.sndbots.domain.geom.Facing(
                  tick % 20 < 10 ? 0 : 30, 0));
      var step = FrozenWatch.observe(state, looking, decision, snapshot(tick, looking));
      state = step.state();
      assertThat(step.frozen()).isEmpty();
    }
  }

  @Test
  void aBodyStillFrozenAtItsSecondReportIsMovedOntoTheNearestWalkableNode() {
    // perfect-balance: a body inside a lamp post was reported at 160, 320, 480 and 640 ticks;
    // dropping its plan each time only re-planned the same way out of a spot it could not leave.
    var graph = SyntheticMap.bake().graph();
    var inWall = new Vec3(SyntheticMap.WALL_X + 0.5, 1, 10.5);
    assertThat(FrozenWatch.rescue(FrozenWatch.FROZEN_TICKS, inWall, graph))
        .as("the first report only drops the plan")
        .isEmpty();
    assertThat(FrozenWatch.rescue(FrozenWatch.RESCUE_TICKS, inWall, graph))
        .as("beside the wall, not on top of it")
        .contains(new Vec3(SyntheticMap.WALL_X - 0.5, 1, 10.5));
    assertThat(
            FrozenWatch.rescue(FrozenWatch.RESCUE_TICKS + FrozenWatch.FROZEN_TICKS, inWall, graph))
        .contains(new Vec3(SyntheticMap.WALL_X - 0.5, 1, 10.5));
  }

  @Test
  void aRescueMovesABodyOffTheSpotItFrozeOn() {
    var graph = SyntheticMap.bake().graph();
    var centred = new Vec3(5.5, 1, 5.5);
    assertThat(FrozenWatch.rescue(FrozenWatch.RESCUE_TICKS, centred, graph))
        .hasValueSatisfying(to -> assertThat(to.distance(centred)).isEqualTo(1));
    assertThat(FrozenWatch.rescue(FrozenWatch.RESCUE_TICKS, centred, graph))
        .as("the same every time")
        .isEqualTo(FrozenWatch.rescue(FrozenWatch.RESCUE_TICKS, centred, graph));
  }

  @Test
  void aBodyWithNoWalkableNodeNearIsLeftWhereItIs() {
    var graph = SyntheticMap.bake().graph();
    assertThat(FrozenWatch.rescue(FrozenWatch.RESCUE_TICKS, new Vec3(5.5, 7, 5.5), graph))
        .as("four blocks above the floor")
        .isEmpty();
  }

  @Test
  void anAbandonedGoalStaysBlockedThroughTheWatchsNextCheck() {
    assertThat(TacticalMemory.BLOCK_TICKS).isGreaterThanOrEqualTo(FrozenWatch.FROZEN_TICKS);
    var goal = new Vec3(20.5, 1, 20.5);
    var plan =
        Plan.of(
            Option.TAKE_SLOT,
            0,
            new PlanStep.Route(
                goal, com.shepherdjerred.thestorm.sndbots.domain.world.Stance.CAUTIOUS, true));
    var abandoned =
        new TacticsState(Optional.of(plan), 0, 1, 0, RewindClock.UNSTARTED, TacticalMemory.EMPTY)
            .abandon(160);
    assertThat(abandoned.plan()).isEmpty();
    assertThat(abandoned.memory().excludes(goal, 160 + FrozenWatch.FROZEN_TICKS - 1)).isTrue();
  }
}
