package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Goal;
import com.shepherdjerred.thestorm.sndbots.domain.map.DistanceField;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.WaysIn;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.function.BooleanSupplier;

/**
 * How far it is from everywhere to some place by the map as it was made, for those whose own search
 * cannot see that far. One answer does for everybody going there, wherever they are by then.
 */
final class Guides {
  /** How many to keep: about as many as there are posts being gone to at once. */
  static final int KEPT = 48;

  private static final int SNAP = 3;

  /** How far up and down the map's ground may be from where a body stands on the ground now. */
  private static final int SHIFTED = 6;

  private final NavGraph graph;
  private Optional<WaysIn> ways = Optional.empty();
  private final Map<Integer, DistanceField> fields =
      new LinkedHashMap<>(KEPT, 0.75f, true) {
        private static final long serialVersionUID = 1;

        @Override
        protected boolean removeEldestEntry(Map.Entry<Integer, DistanceField> eldest) {
          return size() > KEPT;
        }
      };

  Guides(NavGraph graph) {
    this.graph = graph;
  }

  /**
   * The guide from {@code from} to {@code end}, if the map has ground there and a way.
   *
   * @param may asked only when it has yet to be worked out, whether there is time to
   */
  Optional<Goal.Guide> to(Vec3 from, Vec3 end, BooleanSupplier may) {
    var node = graph.nearestNodeWithin(end, SNAP);
    if (node.isEmpty()) return Optional.empty();
    var goal = node.getAsInt();
    var known = known(goal);
    if (known.isEmpty() && may.getAsBoolean()) {
      known = Optional.of(ways().to(goal));
      keep(goal, known.orElseThrow());
    }
    var here = graph.nearestNodeWithin(from, SNAP);
    return known
        .filter(field -> here.isEmpty() || field.reachable(here.getAsInt()))
        .map(field -> (x, y, z) -> ticks(field, x, y, z));
  }

  /** Laid out when first needed, as most battles never do. */
  private synchronized WaysIn ways() {
    if (ways.isEmpty()) ways = Optional.of(new WaysIn(graph));
    return ways.orElseThrow();
  }

  private synchronized Optional<DistanceField> known(int goal) {
    return Optional.ofNullable(fields.get(goal));
  }

  private synchronized void keep(int goal, DistanceField field) {
    fields.put(goal, field);
  }

  /** Nothing where the map has no ground or no way: only a look at the blocks can tell. */
  private double ticks(DistanceField field, int x, int y, int z) {
    for (var off = 0; off <= SHIFTED; off++) {
      var node = nodeAt(x, y + off, z);
      if (node.isEmpty()) node = nodeAt(x, y - off, z);
      if (node.isPresent()) return field.reachable(node.getAsInt()) ? field.at(node.getAsInt()) : 0;
    }
    return 0;
  }

  private OptionalInt nodeAt(int x, int y, int z) {
    return graph.nodeAt(new BlockPos(x, y, z));
  }
}
