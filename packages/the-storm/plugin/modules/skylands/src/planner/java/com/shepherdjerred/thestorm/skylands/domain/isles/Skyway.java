package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/**
 * The main road of the world. From the hub it grows an arm toward each side of the map in turn, as
 * far as five bridges will take it. Every one of these can be walked. Then a few broken bridges
 * lead off it.
 */
final class Skyway {
  private static final int WHOLE = Kind.GREAT_BRIDGE.count().wanted();
  private static final int BROKEN = 3;
  private static final int LONGEST = 5;

  private final Draft draft;
  private final BridgePlanner bridges;
  private final Set<Long> banned = new HashSet<>();

  /** The lands it joins, in the order it got there. */
  private final Set<Island> on = new LinkedHashSet<>();

  private int made;

  Skyway(Draft draft, Fits fits) {
    this.draft = draft;
    bridges = new BridgePlanner(draft, fits);
  }

  void build(List<Island> base) {
    draft.dice(Kind.GREAT_BRIDGE);
    var nodes = base.stream().filter(l -> l.r > 78).toList();
    on.add(base.getFirst());
    var arm = 0;
    for (var t = 0; t < 200 && made < WHOLE && arm < 4; t++) {
      var ways = new Ways(nodes);
      var goal = ways.goal(arm);
      if (goal == null || walk(ways, goal)) arm++;
    }
    var spurs = 0;
    for (var u : List.copyOf(on)) if (spurs < BROKEN && spur(u, nodes)) spurs++;
  }

  /** Builds the bridges to a land. False when one of them cannot be. */
  private boolean walk(Ways ways, Island goal) {
    for (var v : ways.row(goal)) {
      var u = ways.from(v);
      if (!bridges.link(u, v, false)) {
        banned.add(Draft.pair(u, v));
        return false;
      }
      on.add(v);
      made++;
    }
    return true;
  }

  private boolean spur(Island u, List<Island> nodes) {
    if (Draft.ring(u) == 0) return false;
    for (var v : nodes) {
      if (on.contains(v) || draft.linked(u, v)) continue;
      var gap = draft.coast(u, v);
      if (gap > 60 && gap < 230 && Math.abs(u.y - v.y) < 50 && bridges.link(u, v, true)) {
        return true;
      }
    }
    return false;
  }

  /** The cheapest way from the road to every other land, by bridges that could be built. */
  private final class Ways {
    private final Map<Island, Double> cost = new HashMap<>();
    private final Map<Island, Island> from = new HashMap<>();
    private final Map<Island, Integer> hops = new HashMap<>();
    private final Set<Island> todo = new LinkedHashSet<>();
    private final Set<Island> done = new LinkedHashSet<>();

    Ways(List<Island> nodes) {
      for (var i : on) {
        cost.put(i, 0.0);
        hops.put(i, 0);
        todo.add(i);
      }
      for (var u = nearest(); u != null; u = nearest()) {
        done.add(u);
        for (var v : nodes) {
          if (!done.contains(v) && !banned.contains(Draft.pair(u, v))) cross(u, v);
        }
      }
    }

    private double cost(Island i) {
      return cost.getOrDefault(i, 1e9);
    }

    private int hops(Island i) {
      return hops.getOrDefault(i, 0);
    }

    private @Nullable Island nearest() {
      Island best = null;
      for (var i : todo) {
        if (!done.contains(i) && (best == null || cost(i) < cost(best))) best = i;
      }
      return best;
    }

    private void cross(Island u, Island v) {
      var gap = draft.coast(u, v);
      var rise = Math.abs(u.y - v.y);
      if (gap < 30 || gap > 400 || rise > gap * .25) return;
      var c = cost(u) + gap + rise + 90;
      if (c >= cost(v)) return;
      cost.put(v, c);
      from.put(v, u);
      hops.put(v, hops(u) + 1);
      todo.add(v);
    }

    /** The land furthest out on one side of the map. */
    @Nullable Island goal(int arm) {
      Island goal = null;
      var best = 0.0;
      for (var v : done) {
        if (on.contains(v) || hops(v) > Math.min(LONGEST, WHOLE - made)) continue;
        var ahead = v.x * Turn.dx((arm + 2) % 4) + v.z * Turn.dz((arm + 2) % 4);
        var aside = Math.abs(v.x * Turn.dz(arm)) + Math.abs(v.z * Turn.dx(arm));
        if (aside > ahead * 1.1) continue;
        var far = ahead - aside * .3;
        if (far > best) {
          best = far;
          goal = v;
        }
      }
      return goal;
    }

    Island from(Island v) {
      var u = from.get(v);
      if (u == null) throw new IllegalStateException("No way to island " + v.id);
      return u;
    }

    /** The lands on the way, from the road outward. */
    List<Island> row(Island goal) {
      var row = new ArrayList<Island>();
      for (var v = goal; !on.contains(v); v = from(v)) row.add(v);
      Collections.reverse(row);
      return row;
    }
  }
}
