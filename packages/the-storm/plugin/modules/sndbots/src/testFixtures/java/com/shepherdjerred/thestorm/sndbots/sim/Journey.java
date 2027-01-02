package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavPath;
import java.util.Optional;

/**
 * One walk towards one place.
 *
 * @param start where it began
 * @param goal where it was headed
 * @param walked how far the body has gone since
 */
record Journey(Vec3 start, Vec3 goal, double walked) {

  /** A goal this near the last one is the same walk. */
  private static final double SAME = 1;

  boolean towards(Vec3 place) {
    return goal.distance(place) <= SAME;
  }

  Journey further(double distance) {
    return new Journey(start, goal, walked + distance);
  }

  /** The shortest way the map has from where this began to {@code end}, in blocks. */
  Optional<Double> shortest(NavGraph graph, Vec3 end) {
    var from = graph.nearestNodeWithin(start, 2);
    var to = graph.nearestNodeWithin(end, 2);
    if (from.isEmpty() || to.isEmpty()) return Optional.empty();
    return graph.path(from.getAsInt(), to.getAsInt()).map(Journey::length);
  }

  private static double length(NavPath path) {
    var length = 0.0;
    for (var n = 1; n < path.waypoints().size(); n++) {
      var step = path.waypoints().get(n).pos();
      length += step.horizontalDistance(path.waypoints().get(n - 1).pos());
    }
    return length;
  }
}
