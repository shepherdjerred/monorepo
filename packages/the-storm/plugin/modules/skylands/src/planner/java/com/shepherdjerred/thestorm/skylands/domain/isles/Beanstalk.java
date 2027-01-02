package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Stalk.IN;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Stalk.OUT;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Stalk.PAST;

import java.util.ArrayList;

/**
 * The Giant Beanstalk: three strands twisted together, with a runner coiling round them wide enough
 * to walk on. Vines on the side toward the shelf climb straight up. Leaves to rest on grow from the
 * runner, one of them holds a nest, and one pod is hollow.
 */
final class Beanstalk {
  private static final String MOSS = "moss_block";

  private final Site s;
  private final Model m;
  private final Noise noise;
  private final Stalk stalk;
  private final double top;

  private Beanstalk(Ground ground, Site s) {
    this.s = s;
    m = new Model(ground, s);
    noise = ground.noise;
    stalk = new Stalk(m);
    top = stalk.top;
  }

  static Model build(Ground ground, Site s) {
    var beanstalk = new Beanstalk(ground, s);
    beanstalk.draw();
    return beanstalk.m.finish();
  }

  private void draw() {
    var vines = new Vines(stalk);
    var foliage = new Foliage(stalk);
    roots();
    trunk();
    vines.hang();
    runner();
    landing();
    for (var hand = -1; hand < 2; hand += 2) grip(hand);
    var start = s.y() + 9 + m.dice.nextDouble(4);
    var total = (int) ((top - 12 - start) / (stalk.pitch * .618));
    for (var k = 0; k <= total; k++) {
      var y = start + k * stalk.pitch * .618;
      if (k == total / 2) new HollowPod(stalk, y).build();
      else if (k == total * 3 / 4) foliage.nest(y);
      else foliage.leaf(y);
      if (k % 2 == 0) foliage.curl(y + 4, k % 4 == 0 ? 1 : -1);
    }
    foliage.crown();
    foliage.ivy();
    vines.mend();
  }

  // ---- stem ----------------------------------------------------------------------------------

  private String skin(int x, int y, int z, double a) {
    var v = Math.sin(a * 2 + y * .16) + .7 * noise.at(x / 3.0, y / 9.0, z / 3.0, 95);
    if (v > .7) return "bamboo_block[axis=y]";
    return v < -.8 ? "green_terracotta" : "lime_terracotta";
  }

  private double girth(double y) {
    var t = (y - s.y()) / (top - s.y());
    var foot = .45 * Math.pow(Math.max(0, 1 - t * 9), 2);
    return 1 + foot - .22 * smooth(t) - .62 * smooth((y - top) / PAST);
  }

  private void trunk() {
    for (var y = s.y() - 5; y <= top + PAST; y++) {
      var c = stalk.axis(y + .5);
      var g = girth(y);
      for (var x = fl(c.x()) - 8; x <= c.x() + 8; x++) {
        for (var z = fl(c.z()) - 8; z <= c.z() + 8; z++) {
          strand(new Spot(x, y, z), new Vec(x + .5 - c.x(), 0, z + .5 - c.z()), g);
        }
      }
    }
  }

  /** The first of the three strands that holds a cell. */
  private void strand(Spot at, Vec off, double girth) {
    for (var k = 0; k < 3; k++) {
      var a = stalk.phase + k * 2.0944 - stalk.turn * at.y() * .17;
      var dx = off.x() - Math.cos(a) * 1.9 * girth;
      var dz = off.z() - Math.sin(a) * 1.9 * girth;
      if (Math.hypot(dx, dz) >= 2.15 * girth) continue;
      m.fill(at.x(), at.y(), at.z(), skin(at.x(), at.y(), at.z(), Math.atan2(dz, dx)));
      return;
    }
  }

  private void roots() {
    var count = 6 + m.dice.nextInt(3);
    for (var k = 0; k < count; k++) {
      var a = stalk.phase + (k + m.dice.nextDouble(.5)) * 2 * Math.PI / count;
      var far = m.dice.nextDouble(7.5, 12);
      var bend = m.dice.nextDouble(-.5, .5);
      var row = new ArrayList<Vec>();
      for (var q = 0; q <= 8; q++) {
        var f = q / 8.0;
        var r = 1.5 + far * f;
        var b = a + bend * f;
        var x = s.x() + .5 + Math.cos(b) * r;
        var z = s.z() + .5 + Math.sin(b) * r;
        var ground = Math.max(s.y() - 6, m.top(false, fl(x), fl(z)));
        row.add(new Vec(x, ground + .6 + 4.5 * Math.pow(1 - f, 2.6) - 1.6 * f, z));
      }
      m.limbs(row, 1.8, .8, stalk::stem);
    }
  }

  // ---- the runner ----------------------------------------------------------------------------

  private void runner() {
    for (var y = (double) s.y(); y <= top; y += .12) {
      var c = stalk.axis(y);
      var a = stalk.angle(y);
      for (var r = IN; r <= OUT + .9; r += .4) {
        tread(fl(c.x() + Math.cos(a) * r), fl(c.z() + Math.sin(a) * r), y, r);
      }
    }
    for (var y = s.y() + 2.0; y < top - 2; y += stalk.pitch / 5) {
      var strut = new Model.Limb(stalk.axis(y - 1.5), stalk.ring(y - 1.2, 6), .9, .8);
      m.limb(strut, stalk::stem);
    }
  }

  private void tread(int x, int z, double h, double r) {
    var q = Math.round(h * 2) / 2.0;
    var y = fl(q);
    if (taken(x, y, z)) return;
    if (r > OUT) {
      edge(x, z, h, y);
      return;
    }
    m.set(x, y - 1, z, MOSS);
    m.fill(x, y - 2, z, stalk.stem(x, y - 2, z));
    if (r > IN + .7 && r < OUT - .6) m.fill(x, y - 3, z, stalk.stem(x, y - 3, z));
    if (q > y) m.set(x, y, z, "mossy_cobblestone_slab[type=bottom]");
    if (q > y) stalk.open(x, y + 1, z, 3);
    else stalk.open(x, y, z, 3);
  }

  private boolean taken(int x, int y, int z) {
    for (var k = -2; k <= 1; k++) {
      var b = m.get(x, y + k, z);
      if (!Shapes.air(b) && !Vines.vine(b)) return true;
    }
    return stalk.vine(x, y - 1, z)
        || stalk.vine(x, y, z)
        || (m.rock(x, y, z) && m.rock(x, y + 1, z));
  }

  /** Leaves along the outside, with gaps. */
  private void edge(int x, int z, double h, int y) {
    var block = stalk.leaves(x, y, z);
    m.fill(x, y - 1, z, block);
    if (noise.at(x / 5.0, h / 4, z / 5.0, 97) <= -.35) return;
    m.fill(x, y, z, block);
    m.fill(x, y + 1, z, block);
  }

  /** At the top the runner straightens out and grips the rim of the shelf. */
  private void landing() {
    var from = stalk.axis(top);
    var d = stalk.goal.less(from);
    var len = Math.hypot(d.x(), d.z());
    for (var u = 4.4; u <= len + 2; u += .4) {
      for (var v = -3.2; v <= 3.2; v += .4) {
        var x = fl(from.x() + d.x() / len * u - stalk.iz * v);
        var z = fl(from.z() + d.z() / len * u + stalk.ix * v);
        if (Math.abs(v) <= 2.6) plank(x, z, Math.abs(v));
        else if (u <= len - 2) hedge(x, z);
      }
    }
  }

  private void hedge(int x, int z) {
    var y = (int) top;
    var block = stalk.leaves(x, y, z);
    if (!Shapes.AIR.equals(m.get(x, y, z))) m.fill(x, y, z, block);
    m.fill(x, y - 1, z, block);
  }

  private void plank(int x, int z, double aside) {
    var y = (int) top;
    if (stalk.vine(x, y - 1, z)) return;
    if (!m.rock(x, y - 1, z)) m.set(x, y - 1, z, MOSS);
    m.fill(x, y - 2, z, stalk.stem(x, y - 2, z));
    if (aside < 1.6) m.fill(x, y - 3, z, stalk.stem(x, y - 3, z));
    stalk.open(x, y, z, 4);
  }

  /** A root that holds on to the shelf, on one side of the landing. */
  private void grip(int hand) {
    var from = stalk.axis(top);
    var d = stalk.goal.less(from);
    var len = Math.hypot(d.x(), d.z());
    var row = new ArrayList<Vec>();
    for (var q = 0; q <= 7; q++) {
      var f = q / 7.0;
      var u = len * (.35 + .85 * f);
      var x = from.x() + stalk.ix * u - stalk.iz * hand * (1.5 + 4 * f);
      var z = from.z() + stalk.iz * u + stalk.ix * hand * (1.5 + 4 * f);
      var g = m.top(true, fl(x), fl(z));
      var y = g > 0 ? lerp(top - 2, Math.min(g + .4, top + 3), f) : top - 2.5;
      row.add(new Vec(x, y, z));
    }
    m.limbs(row, 1.2, .7, stalk::stem);
  }
}
