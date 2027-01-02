package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;

import java.util.ArrayList;
import java.util.List;

/** The curve that a Sky Leviathan's back makes from the tail to the skull. */
final class Spine {
  /** From the middle of the skull back to the hole the spine enters by. */
  private static final int NAPE = 11;

  /** How high that hole is above the ground, and the end of the tail. */
  private static final int RISE = 6;

  private static final int TAIL = 2;

  /** Distance between two points of the curve. */
  static final double STEP = .5;

  private static final int SAMPLES = 4000;

  private final Model m;
  final List<Bone> bones = new ArrayList<>();
  final double length;

  /**
   * One point of the spine.
   *
   * @param to which way it runs
   * @param t how far along: 0 at the tail, 1 at the skull
   * @param size how thick it is
   */
  record Bone(Vec at, Vec to, double t, double size) {}

  Spine(Model m) {
    this.m = m;
    var row = row(m.site);
    length = row.size() * STEP;
    var h = heights(row);
    var last = row.size() - 1;
    for (var k = 0; k <= last; k++) {
      var p = row.get(k);
      var o = Math.max(0, k - 1);
      var q = Math.min(k + 1, last);
      var to =
          new Vec(row.get(q).x() - row.get(o).x(), h[q] - h[o], row.get(q).z() - row.get(o).z());
      var t = k / (double) last;
      var size = 2.3 + 2 * smooth(t * 1.9) - .9 * smooth((t - .82) * 6);
      bones.add(new Bone(new Vec(p.x(), h[k], p.z()), to.unit(), t, size));
    }
  }

  /** Whether the skull lies at the near end. */
  private static boolean flipped(Site s) {
    return (s.seed() & 4096) != 0;
  }

  /** The tail or the skull. Each faces inland, away from the gap. */
  static Frame end(Site s, boolean skull) {
    var far = skull != flipped(s);
    var side = far ? 1 : -1;
    var turn = Frame.toward(side * (s.ex() - s.x()), side * (s.ez() - s.z()));
    return new Frame(far ? s.line().to() : s.line().from(), turn, s.seed());
  }

  private static List<Vec> row(Site s) {
    var tail = end(s, false);
    var skull = end(s, true);
    var fx = Turn.dx(skull.turn());
    var fz = Turn.dz(skull.turn());
    var a = new Vec(tail.x() + .5, tail.y() + TAIL, tail.z() + .5);
    var b = new Vec(skull.x() + .5 - fx * NAPE, skull.y() + RISE, skull.z() + .5 - fz * NAPE);
    var gap = Math.hypot(b.x() - a.x(), b.z() - a.z());
    var out = new Vec(-Turn.dx(tail.turn()), 0, -Turn.dz(tail.turn())).times(gap * .85);
    var in = new Vec(fx, 0, fz).times(gap * .85);
    var row = new ArrayList<Vec>();
    for (var k = 0; k <= SAMPLES; k++) {
      var t = (double) k / SAMPLES;
      var t2 = t * t;
      var t3 = t2 * t;
      var p =
          a.times(2 * t3 - 3 * t2 + 1)
              .plus(out.times(t3 - 2 * t2 + t))
              .plus(b.times(3 * t2 - 2 * t3))
              .plus(in.times(t3 - t2));
      if (row.isEmpty()
          || Math.hypot(p.x() - row.getLast().x(), p.z() - row.getLast().z()) >= STEP) {
        row.add(p);
      }
    }
    row.set(row.size() - 1, b);
    return row;
  }

  /**
   * It sags between the lands and is draped over their edges: always clear of the ground, never
   * steeper than a walk.
   */
  private double[] heights(List<Vec> row) {
    var size = row.size();
    var a = row.getFirst().y();
    var b = row.getLast().y();
    var h = new double[size];
    var sag = m.dice.nextDouble(8, 14);
    var wave = m.dice.nextDouble(-2.5, 2.5);
    for (var k = 0; k < size; k++) {
      var t = k / (size - 1.0);
      var mid = Math.pow(Math.sin(Math.PI * t), 2);
      h[k] = lerp(a, b, smooth(t)) - sag * mid + wave * Math.sin(4 * Math.PI * t) * mid;
      h[k] = Math.max(h[k], ground(row.get(k), t));
    }
    var grade = Math.max(.42, 1.6 * Math.abs(a - b) / length) * STEP;
    for (var k = 1; k < size; k++) h[k] = Math.max(h[k], h[k - 1] - grade);
    for (var k = size - 2; k >= 0; k--) h[k] = Math.max(h[k], h[k + 1] - grade);
    return even(h);
  }

  /** The lowest it may run: clear of everything around one point. */
  private double ground(Vec p, double t) {
    var far = t < .5 == flipped(m.site);
    var clear = 2.2 * smooth(t * 9) * smooth((1 - t) * 9);
    var out = Double.NEGATIVE_INFINITY;
    for (var dx = -3; dx <= 3; dx += 3) {
      for (var dz = -3; dz <= 3; dz += 3) {
        out = Math.max(out, m.top(far, fl(p.x()) + dx, fl(p.z()) + dz) + clear + 1);
      }
    }
    return out;
  }

  private static double[] even(double[] h) {
    var out = new double[h.length];
    for (var k = 0; k < h.length; k++) {
      var reach = Math.min(9, Math.min(k, h.length - 1 - k));
      var sum = 0.0;
      for (var q = k - reach; q <= k + reach; q++) sum += h[q];
      out[k] = sum / (2 * reach + 1);
    }
    return out;
  }
}
