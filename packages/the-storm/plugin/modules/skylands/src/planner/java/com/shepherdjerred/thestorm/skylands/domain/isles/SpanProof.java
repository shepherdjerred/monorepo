package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.jspecify.annotations.Nullable;

/**
 * Walks, climbs and hooks across the structures that are shaped to their gaps, in the finished
 * world.
 */
final class SpanProof {
  /** Farther than this nobody should have to throw a hook from a broken bridge. */
  private static final double HOOK = 20;

  /** The structure and the ground around it. */
  private static final int AROUND = 34;

  private final Site s;
  private final Island other;
  private final Scene scene;
  private final Map<Long, String> own;
  private final Walker walker;
  private final Report out = new Report();

  private SpanProof(Isles isles, Structure structure) {
    s = structure.site();
    other = Objects.requireNonNull(s.other());
    scene = new Scene(isles);
    own = SpanBlocks.own(structure);
    walker = new Walker(scene, this::near);
  }

  static Report run(Isles isles) {
    var out = new Report();
    isles.plan().built().structures().parallelStream()
        .filter(x -> x.site().spans())
        .map(x -> new SpanProof(isles, x).prove())
        .forEachOrdered(out::add);
    return out;
  }

  private Report prove() {
    var name = s.kind().slug() + " at " + s.line().from();
    var seen = cross(name);
    missed(name, seen);
    SpanBlocks.check(name, new SpanBlocks.Subject(s, scene, own), out);
    return out;
  }

  private boolean near(int x, int z) {
    return s.away(x, z) < AROUND;
  }

  // ---- routes -------------------------------------------------------------------------------

  /** Three blocks down is a safe fall; the skull has hay under it, which takes one more. */
  private Walker.Gait gait(boolean climbs) {
    var drop = s.kind() == Kind.SKY_LEVIATHAN ? 4 : 3;
    return new Walker.Gait(drop, climbs ? s.ey() - 4 : Integer.MIN_VALUE);
  }

  private Set<Long> cross(String name) {
    var near = shore(s.host(), s.line().from());
    var far = shore(other, s.line().to());
    // Somebody climbs a leviathan by its tail.
    var back = s.kind() == Kind.SKY_LEVIATHAN && Spine.end(s, false).x() == s.ex();
    var start = back ? far : near;
    var goal = Set.copyOf(back ? near : far);
    var seen = walker.spread(start, gait(false));
    var hook = 0.0;
    while (Collections.disjoint(seen, goal)) {
      var jump = next(seen);
      if (jump == null) break;
      hook = Math.max(hook, jump.size());
      var more = new HashSet<>(seen);
      more.addAll(walker.spread(List.of(jump.to()), gait(false)));
      seen = more;
      if (hook > HOOK) break;
    }
    var allowed = s.kind() == Kind.GREAT_BRIDGE ? HOOK : 0;
    var crossed = !Collections.disjoint(seen, goal) && hook <= allowed;
    if (crossed) out.fact("%s: widest gap %.0f".formatted(name, hook));
    else out.problem("%s cannot be crossed; widest gap %.0f".formatted(name, hook));
    if (s.kind() == Kind.GIANT_BEANSTALK) {
      var up = walker.spread(start, gait(true));
      out.require(!Collections.disjoint(up, goal), name + " cannot be climbed by its vines");
    }
    return seen;
  }

  /** Natural ground of one island a little way from the structure. */
  private List<Long> shore(Island i, Spot end) {
    var found = new ArrayList<Long>();
    for (var x = end.x() - 24; x <= end.x() + 24; x++) {
      for (var z = end.z() - 24; z <= end.z() + 24; z++) {
        var d = Math.hypot(x - end.x(), z - end.z());
        if (!near(x, z) || d <= 11 || d >= 24) continue;
        var g = scene.isles.ground().span(i, x, z);
        if (g != null && wild(g, x, z)) found.add(Cells.key(x, g.top() + 1, z));
      }
    }
    return found;
  }

  /** Dry ground to stand on that the structure has not changed. */
  private boolean wild(Span g, int x, int z) {
    var y = g.top() + 1;
    return !g.wet()
        && !own.containsKey(Cells.key(x, y - 1, z))
        && !own.containsKey(Cells.key(x, y, z))
        && scene.stand(x, y, z) >= 0;
  }

  private record Jump(long to, double size) {}

  /**
   * The nearest part of the road that has not been reached, measured through the air from where
   * somebody could stand.
   */
  private @Nullable Jump next(Set<Long> seen) {
    var front = seen.stream().mapToDouble(this::along).max().orElse(0);
    var edge = seen.stream().filter(k -> along(k) > front - 8).map(Cells::spot).toList();
    Jump best = null;
    for (var k : own.keySet()) {
      var u = along(k);
      var at = new Spot(Cells.x(k), Cells.y(k) + 1, Cells.z(k));
      if (u <= front || u > front + 40 || scene.stand(at.x(), at.y(), at.z()) < 0) continue;
      var d = edge.stream().mapToDouble(e -> apart(e, at)).min().orElse(Double.MAX_VALUE);
      if (best == null || d < best.size()) best = new Jump(Cells.key(at), d);
    }
    return best;
  }

  private static double apart(Spot a, Spot b) {
    return Math.hypot(Math.hypot(a.x() - b.x(), a.z() - b.z()), a.y() - b.y());
  }

  /** How far toward the far end a cell lies. */
  private double along(long k) {
    var dx = s.ex() - s.x();
    var dz = s.ez() - s.z();
    return ((Cells.x(k) - s.x()) * dx + (Cells.z(k) - s.z()) * dz) / Math.hypot(dx, dz);
  }

  // ---- reward -------------------------------------------------------------------------------

  /** Each site has one reward, and the walk just taken must pass beside it. */
  private void missed(String name, Set<Long> seen) {
    var found = new ArrayList<Spot>();
    for (var c : List.copyOf(scene.chunks.values())) {
      c.each((x, y, z, b) -> {
        if (near(x, z) && reward(b, x, z)) found.add(new Spot(x, y, z));
      });
    }
    out.require(found.size() == 1, name + " has " + found.size() + " rewards");
    for (var v : found) {
      out.require(beside(v, seen), name + " has a reward that nobody can reach at " + v);
    }
  }

  private boolean reward(Block b, int x, int z) {
    if (b.name().equals("vault")) return true;
    return b.name().equals("chest")
        && s.kind() == Kind.GREAT_BRIDGE
        && s.floor() == 0
        && s.away(x, z) < 9
        && Math.hypot(x - s.x(), z - s.z()) > 22
        && Math.hypot(x - s.ex(), z - s.ez()) > 22;
  }

  private static boolean beside(Spot v, Set<Long> seen) {
    for (var k = 0; k < 75; k++) {
      if (seen.contains(Cells.key(v.x() + k % 5 - 2, v.y() - k / 25, v.z() + k / 5 % 5 - 2))) {
        return true;
      }
    }
    return false;
  }
}
