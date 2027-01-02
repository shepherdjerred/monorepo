package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.RouteResult;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;

/** How a plan's step says where to go. */
final class Ways {
  private Ways() {}

  /**
   * The way to {@code goal}: a route over the baked map or, on ground that is no longer as it was
   * baked, only where it ends. There a {@link Wayfinder} finds the way, which depends on nothing
   * but the end, and it alone can tell whether there is one; a route over the map would take longer
   * to plan than all the rest of the thought and be thrown away.
   */
  static RouteResult to(Situation situation, TacticsContext context, Vec3 goal, Planner.Way way) {
    if (!context.overLiveGround()) return Planner.pathTo(situation, context, goal, way);
    if (RouteArrival.settledOnGoalNode(situation, context, goal)) return new RouteResult.Arrived();
    if (situation.self().pos().distance(goal) <= Planner.ON_CELL
        && Planner.workerSettled(situation, context)) return new RouteResult.Arrived();
    var graph = context.nav().graph();
    var node = graph.nearestNodeWithin(goal, Planner.SNAP);
    var end = node.isPresent() ? graph.feet(node.getAsInt()) : goal;
    return new RouteResult.Path(List.of(new Waypoint(end, Hop.WALK)));
  }
}
