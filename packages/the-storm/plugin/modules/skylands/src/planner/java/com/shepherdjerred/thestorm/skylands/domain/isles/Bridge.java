package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.BridgeLine.HEART;
import static com.shepherdjerred.thestorm.skylands.domain.isles.BridgeLine.PIER;
import static com.shepherdjerred.thestorm.skylands.domain.isles.BridgeLine.TERRACE;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * A bridge of the Great Skyway: a straight road on round piers, each rooted in its own floating
 * rock. On the main road bites are missing from the sides. On the broken branches the crowns of
 * some arches have fallen, and half arches reach for each other. The middle pier carries a hall
 * with a chamber under the road.
 */
final class Bridge {
  /** Half the road with its parapets. */
  private static final double HALF = 4.6;

  /** Radius of the terraces at both ends. */
  private static final double WIDE = 8.4;

  private final Site s;
  private final Model m;
  private final Noise noise;
  private final BridgeLine line;
  private final BridgeStone stone;
  private final List<Gap> gaps = new ArrayList<>();

  /** How far down each pier goes. */
  private final int[] depth;

  /**
   * A hole in the road.
   *
   * @param side 0 when it runs right across, or the side a smaller bite was taken from
   */
  private record Gap(double at, double wide, double lean, int side) {}

  private Bridge(Ground ground, Site s) {
    this.s = s;
    m = new Model(ground, s);
    noise = ground.noise;
    line = new BridgeLine(s, m.dice);
    stone = new BridgeStone(noise);
    depth = new int[line.bays + 1];
    for (var k = 0; k < depth.length; k++) depth[k] = 23 + m.dice.nextInt(8);
    wear();
  }

  static Model build(Ground ground, Site s) {
    var bridge = new Bridge(ground, s);
    bridge.draw();
    return bridge.m.finish();
  }

  private boolean broken() {
    return s.floor() != 0;
  }

  private void wear() {
    var order = new ArrayList<Integer>();
    for (var k = 0; k < line.bays; k++) order.add(k);
    Collections.shuffle(order, m.dice);
    if (!broken()) {
      for (var k : order.subList(0, line.bays / 3)) {
        var at = middle(k) + m.dice.nextDouble(-4, 4);
        gaps.add(new Gap(at, m.dice.nextDouble(4, 9), 0, m.dice.nextBoolean() ? 1 : -1));
      }
      return;
    }
    // At least half the arches have lost their crown, never the same ones.
    for (var k : order.subList(0, (line.bays + 1) / 2 + m.dice.nextInt(2))) {
      var at = middle(k) + m.dice.nextDouble(-2, 2);
      gaps.add(new Gap(at, m.dice.nextDouble(9, 14), m.dice.nextDouble(-.5, .5), 0));
    }
  }

  private double middle(int bay) {
    return TERRACE + (bay + .5) * line.bay;
  }

  private void draw() {
    for (var k = 0; k <= line.bays; k++) pier(k);
    var x1 = Math.max(s.x(), s.ex()) + 8;
    var z1 = Math.max(s.z(), s.ez()) + 8;
    for (var x = Math.min(s.x(), s.ex()) - 8; x <= x1; x++) {
      for (var z = Math.min(s.z(), s.ez()) - 8; z <= z1; z++) {
        var u = line.along(x, z);
        var v = line.aside(x, z);
        if (u >= TERRACE && u <= line.length - TERRACE && Math.abs(v) <= HALF + .8) {
          column(x, z, u, v);
        }
      }
    }
    for (var k = 1; k < line.bays; k++) if (k != line.heart) head(k);
    weather();
    var u = line.pier(line.heart);
    var c = line.at(u, line.feet(u));
    m.take((x, y, z) ->
        Math.hypot(x - s.x(), z - s.z()) < 10
            || Math.hypot(x - s.ex(), z - s.ez()) < 10
            || (Math.abs(y - c.y()) < 6 && Math.hypot(x - fl(c.x()), z - fl(c.z())) < 8.2));
  }

  // ---- road ----------------------------------------------------------------------------------

  /** Distance from the nearest hole in the road; less than 0 inside it. */
  private double left(double u, double v, double y) {
    var near = 99.0;
    for (var g : gaps) {
      if (g.side() != 0 && g.side() * v <= 1.6 + 1.2 * noise.at(u / 2, 5, 92)) continue;
      var edge = Math.abs(u - g.at() - g.lean() * v) - g.wide() / 2;
      var rough = 1.6 * noise.at(u / 2.5 + y, v / 1.7 + y * 2, 81);
      near = Math.min(near, edge - rough - 1.2 * noise.at(v / 1.3, y / 1.3, 82));
    }
    return near;
  }

  private void column(int x, int z, double u, double v) {
    var h = line.feet(u);
    var full = fl(h);
    var step = h - full >= .5;
    var a = Math.abs(v);
    var under = line.soffit(u);
    for (var d = 1; d <= Math.ceil(under); d++) {
      var block = under(new Spot(x, full - d, z), new Cut(u, v, d, under));
      if (block != null) m.fill(x, full - d, z, block);
    }
    if (left(u, v, full - 1) < .8 || a > HALF) return;
    if (a > HALF - 1.1) {
      parapet(new Spot(x, full, z), u, step);
      return;
    }
    if (step) m.fill(x, full, z, "stone_brick_slab[type=bottom]");
    m.clear(x, full + (step ? 1 : 0), z, 4);
  }

  /**
   * One block under the road.
   *
   * @param d how far under the road it is
   * @param under how far down the bridge goes there
   */
  private record Cut(double u, double v, int d, double under) {
    boolean ring() {
      return d > under - 1.9;
    }
  }

  private @Nullable String under(Spot at, Cut c) {
    if (left(c.u(), c.v(), at.y()) < Math.max(0, 2 - c.d()) * .8) return null;
    var a = Math.abs(c.v());
    if (a > HALF && c.d() != 2 && !(c.ring() && c.d() < 13)) return null;
    var eye = line.hole(c.u(), c.d());
    if (eye < 1.9) return null;
    var edge = a > HALF - 1.1;
    if (c.d() == 1 && a < HALF - 1.1) return stone.pave(at.x(), at.z(), c.v());
    if (c.ring() || eye < 3) return stone.trim(at.x(), at.y(), at.z());
    return edge ? stone.wall(at.x(), at.y(), at.z()) : stone.core(at.x(), at.y(), at.z());
  }

  private void parapet(Spot at, double u, boolean step) {
    var x = at.x();
    var y = at.y();
    var z = at.z();
    var top = noise.at(x / 9.0, z / 9.0, 83) > .42 ? 1 : 2;
    for (var k = 0; k < top; k++) m.fill(x, y + k, z, stone.wall(x, y + k, z));
    if (top == 1) {
      if (step) m.fill(x, y + 1, z, BridgeStone.CAP);
      return;
    }
    var post = Math.floorMod(fl(u), 8) == 0;
    m.fill(x, y + 2, z, post ? stone.trim(x, y + 2, z) : BridgeStone.CAP);
  }

  // ---- piers ---------------------------------------------------------------------------------

  /**
   * @param wide radius under the road
   * @param deep how far down it goes
   */
  private record Pier(double wide, int deep, boolean end, boolean big) {
    double radius(int q) {
      if (end) return wide * Math.pow(1 - (q - 1.0) / (deep + 1), .55);
      if (q <= 2) return wide + (big ? .5 : 1.6);
      var foot = Math.max(0, q - deep + 4);
      if (!big) return wide - .5 + Math.max(0, 5 - q) * .5 + foot * .8;
      return q < 11 ? wide - .3 : Math.max(PIER + .6, wide - .3 - (q - 10) * .8) + foot * .7;
    }

    boolean band(int q) {
      return !end && (q == 2 || q == deep - 3 || q == (big ? 11 : 8));
    }
  }

  private Pier shape(int k) {
    var big = k == line.heart;
    if (line.end(k)) return new Pier(WIDE, 15, true, big);
    return new Pier(big ? HEART : PIER, depth[k] + (big ? 4 : 0), false, big);
  }

  private void pier(int k) {
    var pier = shape(k);
    var u = line.pier(k);
    var c = line.at(u, 0);
    var top = (int) Math.round(line.feet(u));
    for (var x = fl(c.x()) - 11; x <= c.x() + 11; x++) {
      for (var z = fl(c.z()) - 11; z <= c.z() + 11; z++) {
        var d = Math.hypot(x + .5 - c.x(), z + .5 - c.z());
        for (var q = 1; q <= pier.deep(); q++) course(pier, new Spot(x, top - q, z), q, d);
        if (pier.end() && d <= WIDE) terrace(x, top, z, d);
      }
    }
    if (!pier.end()) islet(new Islet(c, top - pier.deep(), pier.big() ? 9.5 : 6.5, k * 37.0));
  }

  private void course(Pier pier, Spot at, int q, double d) {
    var x = at.x();
    var y = at.y();
    var z = at.z();
    var r = pier.radius(q);
    if (d > r + .35 * noise.at(x / 3.0, y / 3.0, z / 3.0, 84)) return;
    if (q == 1 && d < pier.wide() - 1) {
      m.set(x, y, z, stone.plaza(x, z, d));
      return;
    }
    if (d <= r - 1.3) m.fill(x, y, z, stone.core(x, y, z));
    else m.fill(x, y, z, pier.band(q) ? stone.trim(x, y, z) : stone.wall(x, y, z));
  }

  /** The round terrace at a coast takes up the angle between the gate and the road. */
  private void terrace(int x, int top, int z, double d) {
    var u = line.along(x, z);
    var near = u < line.length / 2;
    var out = near ? u - TERRACE : line.length - TERRACE - u;
    var land = m.top(!near, x, z) >= top - 2;
    if (d <= WIDE - 1.2 || out <= 0 || Math.abs(line.aside(x, z)) < HALF - 1.1 || land) {
      m.clear(x, top, z, 5);
      return;
    }
    for (var k = 0; k < 2; k++) m.fill(x, top + k, z, stone.wall(x, top + k, z));
    m.fill(x, top + 2, z, BridgeStone.CAP);
  }

  /**
   * A floating rock.
   *
   * @param salt keeps its outline apart from that of the next one
   */
  private record Islet(Vec middle, int top, double radius, double salt) {}

  private void islet(Islet i) {
    var c = i.middle();
    var r = i.radius();
    for (var x = fl(c.x() - r - 2); x <= c.x() + r + 2; x++) {
      for (var z = fl(c.z() - r - 2); z <= c.z() + r + 2; z++) {
        var d = Math.hypot(x + .5 - c.x(), z + .5 - c.z());
        var q = d / (r + 1.8 * noise.at(x / 5.0 + i.salt(), z / 5.0, 85));
        if (q <= 1) islet(i, x, z, q);
      }
    }
  }

  /**
   * @param q 0 in the middle, 1 at the rim
   */
  private void islet(Islet i, int x, int z, double q) {
    var top = i.top();
    var green = s.host().family != Family.STORM && s.host().family != Family.RUINS;
    var high = top + (int) Math.round(1.5 - 3.5 * q * q + noise.at(x / 4.0, z / 4.0, 86));
    var rough = 1 + .4 * noise.at(x / 4.0 + i.salt(), z / 4.0, 87);
    var thick = 3 + 11 * Math.pow(1 - q, .7) * rough;
    for (var y = top - (int) Math.round(thick); y <= high; y++) {
      var turf = y == high && green && q < .92;
      m.fill(x, y, z, turf ? "moss_block" : stone.rock(new Spot(x, y, z), top, high, green));
    }
  }

  // ---- what stands on the road ---------------------------------------------------------------

  /** The stumps of two lamp pillars, and a place to step aside. */
  private void head(int k) {
    var u = line.pier(k);
    var top = (int) Math.round(line.feet(u));
    var c = line.at(u, 0);
    for (var side = -1; side < 2; side += 2) {
      var x = fl(c.x() - line.uz * side * 5.2);
      var z = fl(c.z() + line.ux * side * 5.2);
      var tall = 3 + m.dice.nextInt(5);
      pillar(new Spot(x, top, z), tall, m.dice.nextInt(3) > 0 || tall > 5);
    }
    refuge(line.at(u, top));
  }

  private void pillar(Spot at, int tall, boolean lit) {
    var x = at.x();
    var y = at.y();
    var z = at.z();
    for (var dx = -1; dx <= 1; dx++) {
      for (var dz = -1; dz <= 1; dz++) {
        m.set(x + dx, y, z + dz, stone.trim(x, y, z));
        var arm = dx == 0 || dz == 0;
        m.set(x + dx, y + 1, z + dz, arm ? stone.trim(x, y, z) : BridgeStone.CAP);
      }
    }
    for (var k = 2; k < tall; k++) m.set(x, y + k, z, stone.wall(x, y + k, z));
    m.set(x, y + tall, z, lit ? "waxed_oxidized_cut_copper" : "sandstone_wall");
    if (lit) m.set(x, y + tall + 1, z, "waxed_copper_lantern");
  }

  /** Parapet around the part of a pier that is wider than the road. */
  private void refuge(Vec c) {
    for (var x = fl(c.x()) - 8; x <= c.x() + 8; x++) {
      for (var z = fl(c.z()) - 8; z <= c.z() + 8; z++) {
        var d = Math.hypot(x + .5 - c.x(), z + .5 - c.z());
        var far = Math.abs(line.aside(x, z)) > HALF - .4;
        if (d > PIER + 1.6 || d <= PIER + .3 || !far) continue;
        for (var k = 0; k < 2; k++) {
          var y = (int) c.y() + k;
          m.fill(x, y, z, stone.wall(x, y, z));
        }
      }
    }
  }

  // ---- weather -------------------------------------------------------------------------------

  /** Vines, moss or icicles on the undersides, by the climate of the land. */
  private void weather() {
    for (var t = 0; t < 150; t++) {
      var u = TERRACE + m.dice.nextDouble() * (line.length - 2 * TERRACE);
      var side = m.dice.nextDouble(-HALF, HALF);
      var drop = 1 + m.dice.nextInt(6);
      var x = fl(s.x() + .5 + line.ux * u - line.uz * side);
      var z = fl(s.z() + .5 + line.uz * u + line.ux * side);
      var y = fl(line.feet(u)) - 2;
      if (m.get(x, y, z) == null) continue;
      while (m.get(x, y, z) != null) y--;
      if (Shapes.thin(m.get(x, y + 1, z))) continue;
      for (var k = 0; k < drop; k++) {
        if (!m.fill(x, y - k, z, growth(k, k == drop - 1, t % 4 == 0))) break;
      }
    }
  }

  private @Nullable String growth(int k, boolean tip, boolean berries) {
    return switch (s.host().family) {
      case FROST -> k > 2 ? null : "packed_ice";
      case STORM, RUINS -> k > 0 ? null : "hanging_roots";
      default ->
          tip ? "cave_vines[age=25,berries=" + berries + "]" : "cave_vines_plant[berries=false]";
    };
  }
}
