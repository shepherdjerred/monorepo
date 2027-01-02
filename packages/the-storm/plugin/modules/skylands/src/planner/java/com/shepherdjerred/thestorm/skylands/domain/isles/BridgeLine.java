package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;

import java.util.Random;

/**
 * Where a bridge runs: a straight line of bays between piers, with a round terrace at each end.
 * Distances along it are measured from the near gate.
 */
final class BridgeLine {
  /** Radius of an ordinary pier, and of the middle one that carries the hall. */
  static final double PIER = 4.6;

  static final double HEART = 8.6;

  /** Distance from a gate to its terrace. */
  static final double TERRACE = 9;

  /** East-west and north-south part of its direction. */
  final double ux;

  final double uz;
  final double length;
  final int bays;
  final double bay;

  /** The pier in the middle. */
  final int heart;

  private final Site site;

  /** Feet on each pier. */
  private final int[] level;

  /**
   * @param dice the site's own, not yet used
   */
  BridgeLine(Site s, Random dice) {
    site = s;
    var dx = s.ex() - s.x();
    var dz = s.ez() - s.z();
    length = Math.hypot(dx, dz);
    ux = dx / length;
    uz = dz / length;
    bays = Math.max(3, (int) Math.round((length - 2 * TERRACE) / (32 + dice.nextInt(5))));
    bay = (length - 2 * TERRACE) / bays;
    heart = Math.clamp(bays / 2 + dice.nextInt(2), 1, bays - 1);
    level = climb();
  }

  /** Where the middle hall stands. */
  static Frame hall(Site s) {
    var line = new BridgeLine(s, new Random(s.seed()));
    var u = line.pier(line.heart);
    var c = line.at(u, 0);
    var at = new Spot(fl(c.x()), (int) Math.round(line.feet(u)), fl(c.z()));
    return new Frame(at, Frame.toward(line.ux, line.uz), s.seed());
  }

  boolean end(int pier) {
    return pier == 0 || pier == bays;
  }

  double pier(int k) {
    return TERRACE + k * bay;
  }

  /** The middle of the road. */
  Vec at(double u, double y) {
    return new Vec(site.x() + .5 + ux * u, y, site.z() + .5 + uz * u);
  }

  double along(double x, double z) {
    return (x - site.x()) * ux + (z - site.z()) * uz;
  }

  /** Distance from the middle of the road, with a sign for the side. */
  double aside(double x, double z) {
    return (z - site.z()) * ux - (x - site.x()) * uz;
  }

  /** Half the length of the level stretch on each pier. */
  private double rest(int k) {
    if (k == heart) return HEART + .8;
    return end(k) ? 8.6 : PIER + 1.9;
  }

  /**
   * Shares the climb out over the sloping stretches, so that no part is steeper than the rest.
   * Gentle bridges arch a little.
   */
  private int[] climb() {
    var run = new double[bays + 1];
    for (var k = 1; k <= bays; k++) run[k] = run[k - 1] + bay - rest(k - 1) - rest(k);
    var steep = Math.max(0, Math.abs(site.ey() - site.y()) / run[bays] - .12);
    var bow = Math.clamp(2.5 - 12 * steep, 0, 2.5);
    var out = new int[bays + 1];
    for (var k = 0; k <= bays; k++) {
      var t = run[k] / run[bays];
      var y = lerp(site.y(), site.ey(), t) + bow * Math.sin(Math.PI * t);
      out[k] = (int) Math.round(y);
    }
    return out;
  }

  double feet(double u) {
    var at = (u - TERRACE) / bay;
    if (at <= 0) return level[0];
    if (at >= bays) return level[bays];
    var k = Math.min(bays - 1, (int) at);
    var from = pier(k) + rest(k);
    var to = TERRACE + (k + 1) * bay - rest(k + 1);
    return lerp(level[k], level[k + 1], Math.clamp((u - from) / (to - from), 0, 1));
  }

  /** How thick the bridge is under the road. */
  double soffit(double u) {
    var q = (u - TERRACE) % bay;
    var x = Math.abs(q - bay / 2) / (bay / 2 - PIER + .5);
    return 2.4 + 13 * (.45 * x * x + .55 * (1 - Math.sqrt(Math.max(0, 1 - x * x))));
  }

  /** Distance from the round opening beside each pier, through which the sky shows. */
  double hole(double u, double depth) {
    var q = (u - TERRACE) % bay;
    var off = Math.min(q, bay - q);
    return Math.hypot(off - PIER - 3.6, depth - 5.2);
  }
}
