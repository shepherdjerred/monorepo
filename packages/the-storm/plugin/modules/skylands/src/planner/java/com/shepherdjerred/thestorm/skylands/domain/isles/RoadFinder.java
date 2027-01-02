package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.PriorityQueue;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/** Finds the easiest way for a road across one island, on a coarse net of nodes. */
final class RoadFinder {
  private static final int GRID = 3;
  private static final double NEVER = 1e18;

  private final Draft draft;
  private final Columns ground;
  private final List<RoadEnd> ends;
  private final List<Site> sites;
  private final Map<Long, Optional<Footing>> footings = new HashMap<>();

  RoadFinder(Draft draft, Columns ground, List<RoadEnd> ends) {
    this.draft = draft;
    this.ground = ground;
    this.ends = ends;
    sites =
        draft.sites.stream()
            .filter(s -> ground.island.equals(s.host()) || ground.island.equals(s.other()))
            .toList();
  }

  /** What a road would stand on at a node. */
  private record Footing(double height, boolean wet) {}

  private record Step(long at, double cost) {}

  static long node(double x, double z) {
    return Grid.key(Math.floorDiv(Noise.fl(x), GRID), Math.floorDiv(Noise.fl(z), GRID));
  }

  /** The column in the middle of a node. */
  static int x(long node) {
    return Grid.keyX(node) * GRID + 1;
  }

  static int z(long node) {
    return Grid.keyZ(node) * GRID + 1;
  }

  /** The nodes from a place to the nearest goal, or null when there is no way. */
  @Nullable List<Long> search(Spot from, Set<Long> goals) {
    var cost = new HashMap<Long, Double>();
    var back = new HashMap<Long, Long>();
    var todo = new PriorityQueue<>(Comparator.comparingDouble(Step::cost));
    var start = node(from.x(), from.z());
    cost.put(start, 0.0);
    todo.add(new Step(start, 0));
    while (!todo.isEmpty()) {
      var step = todo.remove();
      if (step.cost() > cost.getOrDefault(step.at(), 0.0)) continue;
      if (goals.contains(step.at())) return trace(step.at(), back);
      for (var k = 0; k < 9; k++) {
        var next = Grid.key(Grid.keyX(step.at()) + k / 3 - 1, Grid.keyZ(step.at()) + k % 3 - 1);
        var c = k == 4 ? NEVER : step.cost() + cost(step.at(), next);
        if (c >= cost.getOrDefault(next, NEVER)) continue;
        cost.put(next, c);
        back.put(next, step.at());
        todo.add(new Step(next, c));
      }
    }
    return null;
  }

  /** Cost of the way from a node to one beside it, or {@link #NEVER}. */
  private double cost(long from, long to) {
    var footing = footing(to);
    if (footing == null) return NEVER;
    var far = Math.hypot(Grid.keyX(to) - Grid.keyX(from), Grid.keyZ(to) - Grid.keyZ(from)) * GRID;
    return far * effort(from, to, footing, far);
  }

  private static List<Long> trace(long goal, Map<Long, Long> back) {
    var out = new ArrayList<Long>();
    for (Long k = goal; k != null; k = back.get(k)) out.add(k);
    Collections.reverse(out);
    return out;
  }

  /** Cost of each block of the way from one node to the next. Roads wander a little. */
  private double effort(long from, long to, Footing footing, double far) {
    var last = footing(from);
    var rise = last == null ? 0 : Math.abs(footing.height() - last.height()) / far;
    var whim = .35 * (1 + draft.noise.at(x(to) / 40.0, z(to) / 40.0, 402));
    return 1 + 9 * rise * rise + 2 * rise + (footing.wet() ? 5 : 0) + whim;
  }

  private @Nullable Footing footing(long node) {
    return footings
        .computeIfAbsent(node, k -> Optional.ofNullable(measure(x(k), z(k))))
        .orElse(null);
  }

  /** Null where no road may run. */
  private @Nullable Footing measure(int x, int z) {
    var s = ground.at(x, z);
    if (s == null || !ground.inland(x, z)) return null;
    for (var e : ends) if (e.away(x, z) < 7) return new Footing(s.top() + 1, false);
    for (var o : sites) if (bars(o, x, z)) return null;
    return s.wet() ? new Footing(s.water() + 2, true) : new Footing(s.top() + 1, false);
  }

  /** Whether a structure is in the way. */
  private boolean bars(Site s, int x, int z) {
    var away = s.away(x, z);
    if (s.spans()) {
      var near = Math.hypot(x - s.x(), z - s.z());
      var far = Math.hypot(x - s.ex(), z - s.ez());
      return Math.min(near, far) < s.kind().radius() + 1 || away < 8;
    }
    if (s.kind() != Kind.VILLAGE) return away < s.kind().radius() + 4;
    return away < Villages.SQUARE - 3
        || draft.lots.getOrDefault(s, List.of()).stream()
            .anyMatch(
                l -> Math.max(Math.abs(x - l.at().x()), Math.abs(z - l.at().z())) < l.half() + 5);
  }
}
