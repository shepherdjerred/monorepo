package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;

import com.shepherdjerred.thestorm.skylands.domain.isles.Island.Shape;
import java.util.ArrayList;
import java.util.List;

/** Joins the lands with rows of small islands, each within a hop of the next. */
final class Chains {
  private static final int STEPS = 60;
  private static final int TRIES = 14;

  /** Nobody needs another island to cross this. */
  private static final int HOP = 34;

  private final Draft draft;
  private final Maker maker;

  Chains(Draft draft, Maker maker) {
    this.draft = draft;
    this.maker = maker;
  }

  /** One way to every land, and more where two are close together. */
  void place(List<Island> base) {
    var in = new ArrayList<>(List.of(base.getFirst()));
    var left = new ArrayList<>(base.subList(1, base.size()));
    while (!left.isEmpty()) {
      var near = nearest(in, left);
      if (draft.link(near.a(), near.b())) chain(near.a(), near.b());
      in.add(near.b());
      left.remove(near.b());
    }
    for (var u : base) {
      for (var v : base) {
        if (u.id < v.id && draft.coast(u, v) < 75 && draft.link(u, v)) chain(u, v);
      }
    }
  }

  private record Pair(Island a, Island b) {}

  /** The two islands of two groups with the least sky between them. */
  private Pair nearest(List<Island> in, List<Island> left) {
    var best = new Pair(in.getFirst(), left.getFirst());
    var near = 1e9;
    for (var u : in) {
      for (var v : left) {
        var q = draft.linked(u, v) ? 0 : draft.coast(u, v);
        if (q >= near) continue;
        near = q;
        best = new Pair(u, v);
      }
    }
    return best;
  }

  void chain(Island a, Island b) {
    new Chain(a, b).run();
  }

  /** One row, as it grows from the coast of a toward that of b. */
  private final class Chain {
    private final Island a;
    private final Island b;

    /** Where it must get to. */
    private final double ex;

    private final double ez;
    private final double whole;
    private final double bend;

    /** Where the last island ends. */
    private double x;

    private double z;
    private Island last;

    Chain(Island a, Island b) {
      this.a = a;
      this.b = b;
      last = a;
      var d = Math.hypot(b.x - a.x, b.z - a.z);
      var dx = (b.x - a.x) / d;
      var dz = (b.z - a.z) / d;
      var u = draft.reach(a, dx, dz);
      var v = draft.reach(b, -dx, -dz);
      x = a.x + dx * u;
      z = a.z + dz * u;
      ex = b.x - dx * v;
      ez = b.z - dz * v;
      whole = Math.hypot(ex - x, ez - z);
      var steep = Math.abs(b.y - a.y) / Math.max(40, whole);
      var side = draft.dice().nextBoolean() ? 1 : -1;
      bend = side * (draft.roll() * .45 + Math.min(1.1, steep * 1.1));
    }

    void run() {
      for (var k = 0; k < STEPS; k++) {
        var left = Math.hypot(ex - x, ez - z);
        if (left <= HOP) return;
        step(left);
      }
    }

    private void step(double left) {
      var gap = 14 + draft.roll() * 16;
      var r = 14 + Math.pow(draft.roll(), 1.4) * 36;
      if (left < gap * 2 + r * 2 + 12) {
        gap = Math.min(28, left * .3);
        r = Math.max(5, (left - 2 * gap) / 1.75);
      }
      var way = Math.atan2(ez - z, ex - x) + bend * Math.clamp((left - 90) / whole, 0, 1);
      var y = lerp(a.y, b.y, smooth(Math.clamp(1 - (left - r - gap) / whole, 0, 1)));
      for (var k = 0; k < TRIES; k++) {
        var turn = way + (k % 2 == 0 ? 1 : -1) * (k % 7) * .13;
        if (grow(new Next(turn, r * (1 - k * .045), gap, y + lift(k)))) return;
      }
      x += Math.cos(way) * 24;
      z += Math.sin(way) * 24;
    }

    private static double lift(int k) {
      if (k < 7) return 0;
      return k % 2 == 0 ? 26 : -26;
    }

    private record Next(double turn, double size, double gap, double y) {}

    private boolean grow(Next n) {
      var c = Math.cos(n.turn());
      var s = Math.sin(n.turn());
      var at = new Vec(x, Math.clamp(n.y() + (draft.roll() - .5) * 10, 0, 245), z);
      var crater = n.size() > 26 && draft.dice().nextInt(4) == 0;
      var shape = crater ? Shape.CRATER : maker.mesa(n.size());
      var form = new Maker.Form(shape, n.size(), Mood.SHATTER, last);
      var i = maker.make(at, form);
      if (shape != Shape.RIDGE) i.elong = 1 + draft.roll() * .15;
      var q = draft.reach(i, -c, -s) + n.gap();
      i.x = x + c * q;
      i.z = z + s * q;
      if (Math.hypot(i.x, i.z) + n.size() > Draft.LIMIT + 60) return false;
      if (!maker.clear(i, last, new Maker.Room(5, 7))) return false;
      maker.add(i, form);
      last = i;
      var far = draft.reach(i, c, s);
      x = i.x + c * far;
      z = i.z + s * far;
      return true;
    }
  }
}
