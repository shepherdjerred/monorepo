package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.levers;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.Block;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.RouteResult;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Stance;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** What a plan's step says of the way: a route on the baked map, and on live ground its end. */
final class WaysTest {

  private static final NavArtifact NAV = SyntheticMap.bake();
  private static final Vec3 START = new Vec3(5.5, 1, 5.5);
  private static final Planner.Way WAY = new Planner.Way(Stance.AGGRESSIVE, false);

  private final TacticsContext baked =
      new TacticsContext(
          NAV,
          levers(1),
          new Style(0.5, 0.5, 0.5, 0.5),
          Kit.TROOPER,
          Archetype.TACTICIAN,
          Set.of(),
          42,
          null);

  private static Situation at(Vec3 feet) {
    var self = combatant(1, RED, feet);
    var snapshot =
        new WorldSnapshot(
            10,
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
    return new Situation(
        self,
        snapshot,
        new Percept(PerceptionState.EMPTY, List.of(), 10),
        Blackboard.open(RED, Strategy.RUSH),
        Role.ROTATE);
  }

  private static RouteResult toEnd(Vec3 end) {
    return new RouteResult.Path(List.of(new Waypoint(end, Hop.WALK)));
  }

  /** Ground all blown away, as only a wayfinder looks at it. */
  private TacticsContext live() {
    var ground = BlockGrid.of(NAV.grid().bounds(), (x, y, z) -> Block.AIR);
    return baked.over(ground.publish());
  }

  @Test
  void onTheBakedMapItIsTheRouteAsEver() {
    var goal = START.plus(12, 0, 15);
    var route = Ways.to(at(START), baked, goal, WAY);
    assertThat(route).isEqualTo(Planner.pathTo(at(START), baked, goal, WAY));
    assertThat(route.waypoints()).hasSizeGreaterThan(1);
  }

  @Test
  void onLiveGroundItIsWhereTheRouteWouldEnd() {
    var goal = START.plus(12, 0, 15);
    var route = Planner.pathTo(at(START), baked, goal, WAY).waypoints();
    assertThat(Ways.to(at(START), live(), goal, WAY)).isEqualTo(toEnd(route.getLast().pos()));
  }

  @Test
  void aBodyThatIsThereHasArrivedOnEither() {
    assertThat(Ways.to(at(START), baked, START, WAY)).isInstanceOf(RouteResult.Arrived.class);
    assertThat(Ways.to(at(START), live(), START, WAY)).isInstanceOf(RouteResult.Arrived.class);
  }

  @Test
  void whatTheMapHasNoGroundForIsForTheLiveGroundToJudge() {
    var aloft = new Vec3(20.5, 9, 5.5);
    assertThat(Ways.to(at(START), baked, aloft, WAY))
        .isEqualTo(new RouteResult.Unreachable(aloft, RouteResult.Problem.GOAL_OUTSIDE_NAVIGATION));
    assertThat(Ways.to(at(START), live(), aloft, WAY)).isEqualTo(toEnd(aloft));
  }
}
