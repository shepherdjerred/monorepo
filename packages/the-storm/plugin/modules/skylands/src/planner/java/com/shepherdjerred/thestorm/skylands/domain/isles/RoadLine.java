package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;

import java.util.ArrayList;
import java.util.List;

/** One stretch of road, with its corners rounded and its climb evened out. */
final class RoadLine {
  /** Distance between two points of the line. */
  static final double STEP = .5;

  /** How many points at each end stay at the height of that end. */
  private static final int LEVEL = 8;

  private static final int WINDOW = 14;
  private static final double GIVE = .22;

  /** Points along the middle of the road, with y where somebody's feet are. */
  final List<Vec> points;

  private final Columns ground;

  /**
   * @param nodes from the first end to where the road joins one that is there already
   * @param joint that place
   */
  RoadLine(Columns ground, Spot from, List<Long> nodes, Vec joint) {
    this.ground = ground;
    var row = row(round(corners(from, nodes, joint)));
    var heights = heights(row, from.y());
    pin(heights, from.y(), joint.y());
    settle(heights);
    points = new ArrayList<>();
    for (var k = 0; k < row.size(); k++) {
      points.add(new Vec(row.get(k).x(), heights[k], row.get(k).z()));
    }
  }

  private static List<Vec> corners(Spot from, List<Long> nodes, Vec joint) {
    var line = new ArrayList<Vec>();
    line.add(new Vec(from.x() + .5, 0, from.z() + .5));
    for (var k : nodes.subList(1, nodes.size())) {
      line.add(new Vec(RoadFinder.x(k) + .5, 0, RoadFinder.z(k) + .5));
    }
    line.set(line.size() - 1, new Vec(joint.x(), 0, joint.z()));
    return line;
  }

  private static Vec between(Vec a, Vec b, double t) {
    return new Vec(lerp(a.x(), b.x(), t), 0, lerp(a.z(), b.z(), t));
  }

  /** Cuts every corner three times over. */
  private static List<Vec> round(List<Vec> corners) {
    var line = corners;
    for (var pass = 0; pass < 3; pass++) {
      var next = new ArrayList<Vec>();
      next.add(line.getFirst());
      for (var q = 0; q + 1 < line.size(); q++) {
        next.add(between(line.get(q), line.get(q + 1), .25));
        next.add(between(line.get(q), line.get(q + 1), .75));
      }
      next.add(line.getLast());
      line = next;
    }
    return line;
  }

  private static List<Vec> row(List<Vec> line) {
    var row = new ArrayList<Vec>();
    for (var q = 0; q + 1 < line.size(); q++) {
      var a = line.get(q);
      var b = line.get(q + 1);
      var d = Math.hypot(b.x() - a.x(), b.z() - a.z());
      for (var t = 0.0; t < d; t += STEP) row.add(between(a, b, t / d));
    }
    row.add(line.getLast());
    return row;
  }

  /** The ground along the line, averaged, but never under water. */
  private double[] heights(List<Vec> row, double start) {
    var size = row.size();
    var low = new double[size];
    var h = new double[size];
    for (var q = 0; q < size; q++) {
      var x = fl(row.get(q).x());
      var z = fl(row.get(q).z());
      low[q] = ground.flood(x, z);
      var s = ground.at(x, z);
      if (s == null) h[q] = q == 0 ? start : h[q - 1];
      else h[q] = s.wet() ? s.water() + 2 : s.top() + 1;
    }
    for (var pass = 0; pass < 3; pass++) h = average(h, low);
    return h;
  }

  private static double[] average(double[] h, double[] low) {
    var sum = new double[h.length + 1];
    for (var q = 0; q < h.length; q++) sum[q + 1] = sum[q] + h[q];
    var out = new double[h.length];
    for (var q = 0; q < h.length; q++) {
      var a = Math.max(0, q - WINDOW);
      var b = Math.min(h.length, q + WINDOW + 1);
      out[q] = Math.max(low[q], (sum[b] - sum[a]) / (b - a));
    }
    return out;
  }

  /** Both ends are given. */
  private static void pin(double[] h, double from, double to) {
    var last = h.length - 1;
    h[0] = from;
    h[last] = to;
    for (var q = 1; q < LEVEL && q < h.length / 2; q++) {
      h[q] = from;
      h[last - q] = to;
    }
  }

  /** In between, no step is higher than a slab. */
  private static void settle(double[] h) {
    for (var pass = 0; pass < 400; pass++) {
      var moved = false;
      for (var q = 1; q < h.length; q++) moved |= settle(h, q);
      if (!moved) return;
    }
  }

  /** Evens out one step. False when it was low enough. */
  private static boolean settle(double[] h, int q) {
    var d = h[q] - h[q - 1];
    if (Math.abs(d) <= GIVE + 1e-6) return false;
    var over = (Math.abs(d) - GIVE) * Math.signum(d);
    var first = q - 1 < LEVEL;
    var last = q >= h.length - LEVEL;
    var share = first == last ? .5 : first ? 1 : 0;
    if (share > 0) h[q] -= over * share;
    if (share < 1) h[q - 1] += over * (1 - share);
    return true;
  }
}
