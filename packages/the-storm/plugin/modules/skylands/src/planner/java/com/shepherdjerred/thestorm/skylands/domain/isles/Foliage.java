package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Stalk.OUT;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Stalk.PAST;

import java.util.ArrayList;

/** What grows from a beanstalk: leaves to rest on, pods, a nest, tendrils and the crown. */
final class Foliage {
  private static final String POD = "lime_terracotta";
  private static final String HUSK = "green_terracotta";
  private static final String BEAN = "verdant_froglight[axis=y]";

  private final Stalk stalk;
  private final Model m;

  Foliage(Stalk stalk) {
    this.stalk = stalk;
    m = stalk.m;
  }

  // ---- leaves --------------------------------------------------------------------------------

  /**
   * @param out the way it points
   * @param droop how far its tip hangs down
   */
  private record Leaf(Vec out, double size, double wide, double droop) {
    Vec side() {
      return new Vec(-out.z(), 0, out.x());
    }

    /** Half its width at a share of its length. */
    double wide(double f) {
      return wide * Math.pow(Math.sin(Math.PI * Math.clamp(.16 + .84 * f, 0, 1)), .7);
    }
  }

  void leaf(double h) {
    var a = stalk.angle((int) Math.round(h));
    var out = new Vec(Math.cos(a), 0, Math.sin(a));
    var leaf =
        new Leaf(
            out, m.dice.nextDouble(9, 13), m.dice.nextDouble(4, 5.8), m.dice.nextDouble(1, 3.5));
    var y = (int) Math.round(h);
    grow(leaf, y);
    pods(tip(leaf, y), (int) Math.floor(y - leaf.droop() * .45) - 2, leaf.side());
  }

  /** One level leaf holds a nest. */
  void nest(double h) {
    var y = (int) Math.round(h);
    var a = stalk.angle(y);
    var leaf = new Leaf(new Vec(Math.cos(a), 0, Math.sin(a)), 9.5, 5, 0);
    grow(leaf, y);
    nest(tip(leaf, y), y);
  }

  private Vec tip(Leaf leaf, int y) {
    return stalk.axis(y).plus(leaf.out().times(OUT - .4 + leaf.size() * .72));
  }

  private void grow(Leaf leaf, int y) {
    var c = stalk.axis(y);
    for (var u = 0.0; u <= leaf.size(); u += .4) {
      var f = u / leaf.size();
      var w = leaf.wide(f);
      var ly = (int) Math.floor(y - leaf.droop() * Math.pow(f, 2.4));
      for (var v = -w; v <= w; v += .4) {
        var p = c.plus(leaf.out().times(OUT - .4 + u)).plus(leaf.side().times(v));
        var x = fl(p.x());
        var z = fl(p.z());
        var rib = Math.abs(v) < .5;
        m.fill(x, ly - 1, z, rib ? POD : stalk.leaves(x, ly, z));
        if (rib && f < .8) m.fill(x, ly - 2, z, stalk.stem(x, y, z));
        if (u > 1.4) clip(x, ly, z);
        else stalk.gate(x, y, z);
      }
    }
  }

  private void clip(int x, int y, int z) {
    for (var k = 0; k < 2; k++) m.fill(x, y + k, z, Shapes.AIR);
  }

  /** Something laid a golden-looking egg up here. */
  private void nest(Vec p, int y) {
    var cx = fl(p.x());
    var cz = fl(p.z());
    for (var dx = -3; dx <= 3; dx++) {
      for (var dz = -3; dz <= 3; dz++) {
        var d = Math.hypot(dx, dz);
        if (d > 3.3) continue;
        m.set(cx + dx, y - 1, cz + dz, d < 2 ? "hay_block[axis=y]" : LEAVES);
        m.set(cx + dx, y, cz + dz, d > 1.9 ? rim(dx, dz, d) : Shapes.AIR);
      }
    }
    m.set(cx, y, cz, "yellow_concrete");
    m.set(cx + 1, y, cz, "white_carpet");
    m.set(cx, y, cz - 1, "light_gray_carpet");
  }

  private static String rim(int dx, int dz, double d) {
    var across = d > 2.9 || ((dx + dz) & 1) != 0;
    return across ? "hay_block[axis=x]" : "hay_block[axis=z]";
  }

  private static final String LEAVES = "azalea_leaves[persistent=true]";

  // ---- pods ----------------------------------------------------------------------------------

  private void pods(Vec p, int y, Vec side) {
    var count = 1 + m.dice.nextInt(3);
    for (var k = 0; k < count; k++) {
      var x = fl(p.x() + side.x() * (k - 1) * 2.4);
      var z = fl(p.z() + side.z() * (k - 1) * 2.4);
      var at = y + 2;
      while (at > y - 4 && Shapes.air(m.get(x, at, z))) at--;
      while (!Shapes.air(m.get(x, at, z))) at--;
      if (Shapes.air(m.get(x, at + 1, z)) || m.get(x, at, z) != null) continue;
      pod(new Spot(x, at, z), 4 + m.dice.nextInt(4), 1 + m.dice.nextInt(2));
    }
  }

  /** One bean pod on its stalk, split open along one side to show the beans. */
  private void pod(Spot at, int tall, int cord) {
    var x = at.x();
    var z = at.z();
    for (var k = 0; k < cord; k++) m.fill(x, at.y() - k, z, HUSK);
    var open = m.dice.nextInt(4);
    for (var k = 0; k < tall; k++) {
      var y = at.y() - cord - k;
      var fat = k > 0 && k < tall - 1;
      m.fill(x, y, z, fat && k % 2 == 1 ? BEAN : POD);
      if (fat) shell(new Spot(x, y, z), open, k == 1 || k == tall - 2 ? HUSK : POD);
    }
  }

  /** Three sides of a pod, open toward the fourth. */
  private void shell(Spot at, int open, String block) {
    for (var q = 0; q < 4; q++) {
      if (q != open) m.fill(at.x() + Turn.dx(q), at.y(), at.z() + Turn.dz(q), block);
    }
  }

  // ---- trimmings -----------------------------------------------------------------------------

  /**
   * A thin tendril that reaches out and winds up on itself.
   *
   * @param hand the way it bends: 1 or -1
   */
  void curl(double y, int hand) {
    var a = stalk.angle(y) + Math.PI;
    var c = stalk.axis(y);
    var row = new ArrayList<Vec>();
    for (var q = 0; q <= 22; q++) {
      var f = q / 22.0;
      var wind = (f - .5) * 11;
      var r = f < .5 ? 2 + f * 2 * 8 : 10 - 2.6 * Math.sin(wind) * (1.2 - f);
      var up = f < .5 ? 3.5 * f * f * 4 : 3.5 + 2.6 * (1 - Math.cos(wind)) * (1.2 - f);
      var b = a + hand * f * .5;
      row.add(new Vec(c.x() + Math.cos(b) * r, y + up, c.z() + Math.sin(b) * r));
    }
    m.limbs(row, .8, .55, stalk::stem);
  }

  void crown() {
    for (var k = 0; k < 7; k++) {
      var a = stalk.phase + k * 2.4;
      frond(stalk.top + PAST - k * 1.1, a, 5 + m.dice.nextDouble(3));
    }
    var c = stalk.axis(stalk.top + PAST);
    for (var k = 0; k < 3; k++) {
      m.fill(fl(c.x()), fl(c.y()) + k, fl(c.z()), k == 2 ? BEAN : POD);
    }
  }

  private void frond(double y, double a, double size) {
    var from = stalk.axis(y);
    for (var u = 0.0; u <= size; u += .4) {
      var f = u / size;
      var w = 2.3 * Math.sin(Math.PI * Math.clamp(.12 + .88 * f, 0, 1));
      for (var v = -w; v <= w; v += .4) {
        var x = fl(from.x() + Math.cos(a) * u - Math.sin(a) * v);
        var z = fl(from.z() + Math.sin(a) * u + Math.cos(a) * v);
        var block = Math.abs(v) < .5 ? POD : stalk.leaves(x, (int) y, z);
        m.fill(x, (int) Math.round(y + 2.5 * f - 4.5 * f * f), z, block);
      }
    }
  }

  /** Loose vines under the runner, kept out of the way of anyone walking below. */
  void ivy() {
    var climb = stalk.top - stalk.foot();
    for (var t = 0; t < climb * 1.6; t++) {
      var y = stalk.foot() + 8 + m.dice.nextDouble() * (climb - 10);
      var p = stalk.ring(y, m.dice.nextDouble(OUT, OUT + 1));
      var x = fl(p.x());
      var z = fl(p.z());
      var from = fl(y) - 1;
      while (m.get(x, from, z) != null) from--;
      if (Shapes.thin(m.get(x, from + 1, z))) continue;
      ivy(new Spot(x, from, z), 1 + m.dice.nextInt(5), t % 3 == 0);
    }
  }

  private void ivy(Spot from, int drop, boolean berries) {
    for (var k = 0; k < drop; k++) {
      var vine =
          k == drop - 1
              ? "cave_vines[age=25,berries=" + berries + "]"
              : "cave_vines_plant[berries=" + (m.dice.nextInt(6) == 0) + "]";
      if (!m.fill(from.x(), from.y() - k, from.z(), vine)) return;
    }
  }
}
