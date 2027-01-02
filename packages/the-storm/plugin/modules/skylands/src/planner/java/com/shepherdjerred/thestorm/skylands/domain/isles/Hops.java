package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import org.jspecify.annotations.Nullable;

/** Which islands somebody with a grappling hook can get to from the hub. */
final class Hops {
  /** How far a hook reaches. */
  private static final int REACH = 46;

  private final Draft draft;
  private final Map<Island, Mark> marks = new HashMap<>();
  private final ConcurrentMap<Pair, Seen> seen = new ConcurrentHashMap<>();

  Hops(Draft draft) {
    this.draft = draft;
  }

  private record Pair(Island a, Island b) {}

  /** What was found between two islands, and how often each had been changed by then. */
  private record Seen(int a, int b, boolean joined) {}

  /** Everything about an island that structures change. */
  private record Mark(List<Plot> plots, List<Quay> quays, int version) {
    static Mark next(Island i, @Nullable Mark last) {
      if (last != null && last.plots.equals(i.plots) && last.quays.equals(i.quays)) return last;
      var version = last == null ? 0 : last.version + 1;
      return new Mark(List.copyOf(i.plots), List.copyOf(i.quays), version);
    }
  }

  /** Every island that can be reached. */
  Set<Island> reachable() {
    for (var i : draft.islands) marks.compute(i, Mark::next);
    var links = new ArrayList<Pair>();
    draft.islands.parallelStream()
        .filter(i -> !i.land())
        .flatMap(i -> draft.islands.stream().filter(o -> asked(i, o)).map(o -> new Pair(i, o)))
        .filter(this::joined)
        .forEachOrdered(links::add);
    for (var s : draft.sites) {
      var other = s.other();
      if (other != null) links.add(new Pair(s.host(), other));
    }
    var next = new HashMap<Island, List<Island>>();
    for (var l : links) {
      next.computeIfAbsent(l.a(), k -> new ArrayList<>()).add(l.b());
      next.computeIfAbsent(l.b(), k -> new ArrayList<>()).add(l.a());
    }
    var out = new LinkedHashSet<>(List.of(draft.islands.getFirst()));
    var todo = new ArrayDeque<>(out);
    while (!todo.isEmpty()) {
      for (var o : next.getOrDefault(todo.remove(), List.of())) if (out.add(o)) todo.add(o);
    }
    return out;
  }

  /** Each pair is asked about once, and only when it is close enough to matter. */
  private static boolean asked(Island i, Island o) {
    return !o.equals(i)
        && (o.land() || o.id < i.id)
        && Math.hypot(o.x - i.x, o.z - i.z) < i.r + o.r + REACH + 2;
  }

  /** Measured again only when one of the two has changed. */
  private boolean joined(Pair p) {
    var a = version(p.a());
    var b = version(p.b());
    var was = seen.get(p);
    if (was != null && was.a() == a && was.b() == b) return was.joined();
    var joined = hop(p.a(), p.b()) || (!p.b().land() && hop(p.b(), p.a()));
    seen.put(p, new Seen(a, b, joined));
    return joined;
  }

  private int version(Island i) {
    var mark = marks.get(i);
    return mark == null ? 0 : mark.version();
  }

  /** True when some edge of one island is within reach of the other, in three dimensions. */
  private boolean hop(Island i, Island o) {
    for (var k = 0; k < 48; k++) {
      var c = Math.cos(k * Math.PI / 24);
      var s = Math.sin(k * Math.PI / 24);
      if (hop(i, o, new Edge(c, s, draft.reach(i, c, s) * .97))) return true;
    }
    return false;
  }

  /**
   * @param c east-west part of the direction
   * @param s north-south part
   * @param far distance from the centre to the edge
   */
  private record Edge(double c, double s, double far) {
    double x(Island i, double q) {
      return i.x + c * (far + q);
    }

    double z(Island i, double q) {
      return i.z + s * (far + q);
    }
  }

  private boolean hop(Island i, Island o, Edge e) {
    var rim = draft.span(i, e.x(i, 0), e.z(i, 0));
    for (var q = -(int) Math.min(e.far(), 42); q <= REACH; q += 3) {
      var x = e.x(i, q);
      var z = e.z(i, q);
      var t = draft.span(o, x, z);
      if (t == null) continue;
      var at = q > 0 ? rim : draft.span(i, x, z);
      var high = at == null ? i.y : at.top();
      var low = at == null ? i.y : at.bottom();
      var rise = Math.max(0, Math.max(t.bottom() - high, low - t.top()));
      if (Math.hypot(Math.max(0, q), rise) <= REACH) return true;
    }
    return false;
  }

  static boolean loose(Island i) {
    return i.shape == Shape.SHARD;
  }
}
