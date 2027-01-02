package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Random;
import java.util.Set;
import java.util.stream.Stream;
import org.jspecify.annotations.Nullable;

/**
 * A structure shaped for one place in the world, built whole from its site alone. Air that is
 * written stays clear of everything drawn later with fill.
 */
final class Model {
  /** A group of blocks smaller than this that touches nothing is a crumb. */
  private static final int CRUMB = 150;

  final Site site;
  final Random dice;
  final Noise noise;
  private final Ground ground;
  private final Map<Long, String> cells = new HashMap<>(1 << 15);
  private final Map<Long, Sides> spans = new HashMap<>();

  /** Cells an authored piece covers and lights for itself. */
  private Where taken = (x, y, z) -> false;

  Model(Ground ground, Site site) {
    this.ground = ground;
    this.site = site;
    noise = ground.noise;
    dice = new Random(site.seed());
  }

  /** Some of the cells in the world. */
  @FunctionalInterface
  interface Where {
    boolean at(int x, int y, int z);
  }

  /** What a shape is made of in each cell; null leaves the cell alone. */
  @FunctionalInterface
  interface Paint {
    @Nullable String at(int x, int y, int z);
  }

  // ---- blocks --------------------------------------------------------------------------------

  @Nullable String get(int x, int y, int z) {
    return cells.get(Cells.key(x, y, z));
  }

  void set(int x, int y, int z, String block) {
    if (y > BlockChunk.LOW && y < BlockChunk.HIGH) cells.put(Cells.key(x, y, z), block);
  }

  /** Writes only where nothing has been written and no rock stands. */
  boolean fill(int x, int y, int z, @Nullable String block) {
    if (block == null || get(x, y, z) != null || rock(x, y, z)) return false;
    set(x, y, z, block);
    return true;
  }

  void clear(int x, int y, int z, int height) {
    for (var k = 0; k < height; k++) set(x, y + k, z, Shapes.AIR);
  }

  void take(Where where) {
    taken = where;
  }

  /** Every cell that was written. */
  Map<Long, String> cells() {
    return Map.copyOf(cells);
  }

  // ---- ground --------------------------------------------------------------------------------

  /** One column of the two islands that the structure joins. */
  private record Sides(@Nullable Span near, @Nullable Span far) {
    private static boolean holds(@Nullable Span s, int y) {
      return s != null && y >= s.bottom() && y <= s.top();
    }
  }

  private Sides sides(int x, int z) {
    var other = Objects.requireNonNull(site.other());
    return spans.computeIfAbsent(
        Grid.key(x, z), k -> new Sides(ground.span(site.host(), x, z), ground.span(other, x, z)));
  }

  boolean rock(int x, int y, int z) {
    var s = sides(x, z);
    return Sides.holds(s.near(), y) || Sides.holds(s.far(), y);
  }

  /** Top of the ground of the island at one end, or a very low number over open sky. */
  int top(boolean far, int x, int z) {
    var s = sides(x, z);
    var g = far ? s.far() : s.near();
    return g == null ? -999 : g.top();
  }

  // ---- limbs ---------------------------------------------------------------------------------

  /** A round limb between two points, thinner or thicker toward its end. */
  record Limb(Vec from, Vec to, double near, double far) {
    private boolean holds(int x, int y, int z) {
      var d = to.less(from);
      var len = d.dot(d);
      var q = new Vec(x + .5, y + .5, z + .5).less(from);
      var t = len == 0 ? 0 : Math.clamp(q.dot(d) / len, 0, 1);
      var gap = q.less(d.times(t));
      return gap.dot(gap) <= Math.pow(lerp(near, far, t), 2);
    }
  }

  void limb(Limb l, Paint paint) {
    var m = Math.max(l.near(), l.far()) + 1;
    var a = l.from();
    var b = l.to();
    for (var x = fl(Math.min(a.x(), b.x()) - m); x <= Math.max(a.x(), b.x()) + m; x++) {
      for (var y = fl(Math.min(a.y(), b.y()) - m); y <= Math.max(a.y(), b.y()) + m; y++) {
        for (var z = fl(Math.min(a.z(), b.z()) - m); z <= Math.max(a.z(), b.z()) + m; z++) {
          if (l.holds(x, y, z)) fill(x, y, z, paint.at(x, y, z));
        }
      }
    }
    core(a, b.less(a), paint);
  }

  /** The core joins face to face, however thin the limb is. */
  private void core(Vec a, Vec d, Paint paint) {
    var steps = (int) Math.ceil(Math.sqrt(d.dot(d)) * 3) + 1;
    var x = fl(a.x());
    var y = fl(a.y());
    var z = fl(a.z());
    for (var k = 0; k <= steps; k++) {
      var q = a.plus(d.times((double) k / steps));
      while (x != fl(q.x()) || y != fl(q.y()) || z != fl(q.z())) {
        if (x != fl(q.x())) x += toward(x, q.x());
        else if (z != fl(q.z())) z += toward(z, q.z());
        else y += toward(y, q.y());
        fill(x, y, z, paint.at(x, y, z));
      }
    }
  }

  private static int toward(int from, double to) {
    return fl(to) > from ? 1 : -1;
  }

  /** A limb through a row of points. */
  void limbs(List<Vec> row, double near, double far, Paint paint) {
    for (var k = 1; k < row.size(); k++) {
      var from = lerp(near, far, (k - 1.0) / (row.size() - 1));
      var to = lerp(near, far, (double) k / (row.size() - 1));
      limb(new Limb(row.get(k - 1), row.get(k), from, to), paint);
    }
  }

  static String axis(Vec d) {
    var x = Math.abs(d.x());
    var y = Math.abs(d.y());
    var z = Math.abs(d.z());
    if (y >= x && y >= z) return "y";
    return x > z ? "x" : "z";
  }

  // ---- finishing -----------------------------------------------------------------------------

  private boolean solid(int x, int y, int z) {
    var b = get(x, y, z);
    return b == null ? rock(x, y, z) : !Shapes.thin(b);
  }

  /** Dim hidden light wherever something could appear in the dark on top of the structure. */
  Model finish() {
    prune();
    var level = new HashMap<Long, Integer>();
    cells.forEach((k, b) -> shine(level, k, Shapes.glow(b)));
    var floors =
        cells.entrySet().stream()
            .filter(e -> !Shapes.thin(e.getValue()) || e.getValue().contains("slab"))
            .map(Map.Entry::getKey)
            .sorted()
            .toList();
    for (var k : floors) {
      var x = Cells.x(k);
      var y = Cells.y(k) + 1;
      var z = Cells.z(k);
      var at = Cells.key(x, y, z);
      if (taken.at(x, y, z) || !free(x, y, z) || level.getOrDefault(at, 0) > 0) continue;
      set(x, y, z, Shapes.LIGHT);
      shine(level, at, Shapes.glow(Shapes.LIGHT));
    }
    return this;
  }

  /** Room for something to appear in. */
  private boolean free(int x, int y, int z) {
    return Shapes.air(get(x, y, z)) && !rock(x, y, z) && !solid(x, y + 1, z);
  }

  /** Sweeps away crumbs that broken edges and thin tips leave behind. */
  private void prune() {
    var seen = new HashSet<Long>();
    for (var start : cells.keySet().stream().sorted().toList()) {
      if (Shapes.air(cells.get(start)) || !seen.add(start)) continue;
      var group = new ArrayList<>(List.of(start));
      var held = false;
      for (var k = 0; k < group.size(); k++) held |= join(group.get(k), group, seen);
      if (!held && group.size() < CRUMB) group.forEach(cells::remove);
    }
  }

  /** Adds the blocks beside one to its group. True when it touches land. */
  private boolean join(long from, List<Long> group, Set<Long> seen) {
    var held = false;
    for (var d : Shapes.NEAR) {
      var at = Cells.beside(from, d);
      var b = cells.get(at);
      if (b == null) held |= rock(Cells.x(at), Cells.y(at), Cells.z(at));
      else if (!b.equals(Shapes.AIR) && seen.add(at)) group.add(at);
    }
    return held;
  }

  private void shine(Map<Long, Integer> level, long from, int strength) {
    var front = List.of(from);
    for (var v = strength; v > 0 && !front.isEmpty(); v--) {
      var next = new ArrayList<Long>();
      for (var k : front) {
        if (level.getOrDefault(k, 0) >= v) continue;
        level.put(k, v);
        around(k).filter(at -> !solid(Cells.x(at), Cells.y(at), Cells.z(at))).forEach(next::add);
      }
      front = next;
    }
  }

  private static Stream<Long> around(long key) {
    return Shapes.NEAR.stream().map(d -> Cells.beside(key, d));
  }
}
