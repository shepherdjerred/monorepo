package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/** The height of every column of road. */
final class RoadSurface {
  /** Two columns side by side may differ by this much. */
  private static final double GIVE = .45;

  private static final int MOVES = 6_000_000;

  private final Map<Long, Double> high = new HashMap<>();

  /** Heights that the road may not sink under, where there is water. */
  private final Map<Long, Double> least = new HashMap<>();

  /** Heights around the ends, which stay. */
  private final Map<Long, Double> fixed = new HashMap<>();

  private final Deque<Long> todo = new ArrayDeque<>();
  private final Set<Long> queued = new HashSet<>();

  void fix(Spot end) {
    for (var dx = -5; dx <= 5; dx++) {
      for (var dz = -5; dz <= 5; dz++) {
        if (dx * dx + dz * dz >= 26) continue;
        fixed.put(Grid.key(end.x() + dx, end.z() + dz), (double) end.y());
      }
    }
  }

  void set(long column, double height) {
    high.put(column, height);
  }

  void drown(long column, double height) {
    least.put(column, height);
  }

  double height(long column) {
    var height = high.get(column);
    if (height == null) throw new IllegalStateException("No road at " + column);
    return height;
  }

  /**
   * Evens out the whole surface, so that no two columns side by side differ by more than a slab,
   * also where branches meet.
   */
  void even() {
    high.replaceAll((k, v) -> fixed.getOrDefault(k, v));
    high.keySet().stream().sorted().forEach(this::ask);
    for (var t = 0; t < MOVES && !todo.isEmpty(); t++) {
      long k = todo.remove();
      queued.remove(k);
      for (var d = 0; d < 4; d++) {
        var o = Grid.key(Grid.keyX(k) + Turn.dx(d), Grid.keyZ(k) + Turn.dz(d));
        if (high.containsKey(o)) even(k, o);
      }
    }
  }

  private void ask(long column) {
    if (queued.add(column)) todo.add(column);
  }

  private void even(long k, long o) {
    var a = height(k);
    var b = height(o);
    var over = Math.abs(a - b) - GIVE;
    var stays = fixed.containsKey(k);
    var waits = fixed.containsKey(o);
    if (over <= 1e-4 || (stays && waits)) return;
    var sign = Math.signum(a - b);
    var share = stays ? 0 : waits ? 1 : .5;
    move(k, a, a - sign * over * share);
    move(o, b, b + sign * over * (1 - share));
  }

  private void move(long column, double from, double to) {
    var height = Math.max(least.getOrDefault(column, -999.0), to);
    if (height == from) return;
    high.put(column, height);
    ask(column);
  }
}
