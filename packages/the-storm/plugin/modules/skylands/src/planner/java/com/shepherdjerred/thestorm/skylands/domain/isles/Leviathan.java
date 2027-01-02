package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;

import com.shepherdjerred.thestorm.skylands.domain.isles.Model.Limb;
import com.shepherdjerred.thestorm.skylands.domain.isles.Spine.Bone;
import java.util.ArrayList;

/**
 * The Sky Leviathan: a skeleton that fell on its back across two lands. The spine is the road, worn
 * level on top, and the ribs stand up around it. The tail lies at the near end and the skull at the
 * far one, or the other way about.
 */
final class Leviathan {
  /** Length of one vertebra. */
  private static final double LINK = 6.5;

  private static final int PARTS = 18;
  private static final String MUD = "packed_mud";

  private final Model m;
  private final Noise noise;
  private final Spine spine;

  private Leviathan(Ground ground, Site s) {
    m = new Model(ground, s);
    noise = ground.noise;
    spine = new Spine(m);
  }

  static Model build(Ground ground, Site s) {
    var bones = new Leviathan(ground, s);
    bones.draw();
    return bones.m.finish();
  }

  private void draw() {
    spine.bones.forEach(this::road);
    spine.bones.forEach(this::body);
    var links = (int) Math.round(spine.length / LINK);
    for (var k = 0; k <= links; k++) {
      var at = Math.round((k + .42) * LINK / Spine.STEP);
      link(k, spine.bones.get((int) Math.min(spine.bones.size() - 1, at)));
    }
    spine.bones.forEach(this::growth);
  }

  private String bone(Vec way, int x, int y, int z) {
    return noise.at(x / 5.0, y / 5.0, z / 5.0, 92) > .62
        ? "calcite"
        : "bone_block[axis=" + Model.axis(way) + "]";
  }

  // ---- the spine -----------------------------------------------------------------------------

  /** Where along its own link a point of the spine lies: 0 at a joint, .5 at the waist. */
  private double beat(Bone b) {
    var q = b.t() * spine.length / LINK;
    return q - Math.floor(q);
  }

  private boolean joint(Bone b) {
    var q = beat(b);
    return q < .09 || q > .91;
  }

  /** The level top, in half steps, and the room above it. */
  private void road(Bone b) {
    var side = b.to().side();
    var wide = Math.max(1.6, b.size() * .84);
    var h = Math.round(b.at().y() * 2) / 2.0;
    var y = fl(h);
    for (var v = -wide; v <= wide; v += .4) {
      var x = fl(b.at().x() + side.x() * v);
      var z = fl(b.at().z() + side.z() * v);
      if (paved(x, y, z) || (m.rock(x, y, z) && m.rock(x, y + 1, z))) continue;
      m.set(x, y - 1, z, joint(b) ? MUD : bone(b.to(), x, y - 1, z));
      if (h > y) {
        var stuff = joint(b) ? "mud_brick" : "smooth_quartz";
        m.set(x, y, z, stuff + "_slab[type=bottom]");
        m.clear(x, y + 1, z, 3);
      } else {
        m.clear(x, y, z, 4);
      }
    }
  }

  private boolean paved(int x, int y, int z) {
    for (var k = -2; k <= 1; k++) if (!Shapes.air(m.get(x, y + k, z))) return true;
    return false;
  }

  private void body(Bone b) {
    var q = Math.abs(beat(b) - .5) * 2;
    var r = b.size() * (joint(b) ? .74 : .76 + .26 * Math.pow(q, 2.5));
    var drop = b.size() * .55;
    var side = b.to().side();
    var up = new Vec(0, 1, 0);
    for (var v = -r; v <= r; v += .45) {
      for (var d = -r; d <= drop - .4; d += .45) {
        if (v * v + d * d > r * r) continue;
        var p = b.at().plus(side.times(v)).plus(up.times(d - drop - .5));
        var x = fl(p.x());
        var y = fl(p.y());
        var z = fl(p.z());
        m.fill(x, y, z, joint(b) ? MUD : bone(b.to(), x, y, z));
      }
    }
  }

  // ---- what one vertebra carries -------------------------------------------------------------

  /** A blade below, and ribs or short wings at the sides. */
  private void link(int k, Bone b) {
    var t = b.t();
    if (t > .06 && t < .97) blade(b);
    for (var hand = -1; hand < 2; hand += 2) {
      var side = b.to().side();
      if (t > .2 && t < .87) rib(k, b, side.times(hand));
      else if (t > .07 && t < .97) wing(b, side, hand);
    }
  }

  private void blade(Bone b) {
    var back = b.to().times(-1);
    var keel = 2.5 + 6 * Math.sin(Math.PI * Math.clamp(b.t() * 1.05, 0, 1));
    var root = b.at().plus(new Vec(0, -b.size() * 1.35, 0));
    var tip = root.plus(new Vec(back.x() * keel * .55, -keel, back.z() * keel * .55));
    Model.Paint paint = (x, y, z) -> bone(new Vec(0, 1, 0), x, y, z);
    m.limb(new Limb(root, tip, 1.15, .6), paint);
    m.limb(new Limb(root.plus(b.to().times(1.2)), tip, .9, .5), paint);
  }

  private void wing(Bone b, Vec side, int hand) {
    var back = b.to().times(-1);
    var from = b.at().plus(side.times(hand * b.size() * .7)).plus(new Vec(0, -1.6, 0));
    var to =
        from.plus(side.times(hand * (2 + b.size() * .7)))
            .plus(new Vec(back.x() * 2, .9, back.z() * 2));
    m.limb(new Limb(from, to, 1.1, .7), (x, y, z) -> bone(side, x, y, z));
  }

  private void rib(int k, Bone b, Vec side) {
    var t = (b.t() - .2) / .67;
    var swell = Math.pow(Math.sin(Math.PI * Math.clamp(.12 + .8 * t, 0, 1)), .8);
    var wide = 5 + 8 * swell;
    var high = 8 + 17 * swell;
    var lean = b.to().times(-1);
    var stop = stop();
    var row = new ArrayList<Vec>();
    row.add(b.at().plus(side.times(b.size() * .55)).plus(new Vec(0, -1.9, 0)));
    for (var q = 0; q <= PARTS * stop; q++) {
      var f = Math.toRadians(-62 + 124.0 * q / PARTS);
      var up = high * (.5 + .5 * Math.sin(f)) - .9;
      var off = lean.times(.22 * up);
      var out = Math.cos(f) * wide + 1.1 * (1 - (double) q / PARTS);
      row.add(b.at().plus(side.times(out)).plus(new Vec(off.x(), up, off.z())));
    }
    for (var q = 1; q < row.size(); q++) {
      var way = row.get(q).less(row.get(q - 1));
      var near = 1.5 - .7 * (q - 1) / PARTS;
      var far = 1.5 - .7 * q / PARTS;
      m.limb(new Limb(row.get(q - 1), row.get(q), near, far), (x, y, z) -> bone(way, x, y, z));
    }
    if (stop > .9 && k % 3 == (side.x() + side.z() > 0 ? 0 : 1)) lamp(row.getLast());
  }

  /** How much of a rib is left: now and then it has broken off. */
  private double stop() {
    var luck = m.dice.nextDouble();
    if (luck < .07) return .22 + m.dice.nextDouble() * .15;
    if (luck < .24) return .5 + m.dice.nextDouble() * .3;
    return .97 + .05 * m.dice.nextDouble();
  }

  /** A lantern left by climbers, on a chain from the tip of a rib. */
  private void lamp(Vec tip) {
    var x = fl(tip.x());
    var z = fl(tip.z());
    var y = fl(tip.y()) + 1;
    while (y > tip.y() - 4 && Shapes.thin(m.get(x, y, z))) y--;
    if (Shapes.thin(m.get(x, y, z))) return;
    y--;
    while (!Shapes.air(m.get(x, y, z))) y--;
    var drop = 3 + m.dice.nextInt(5);
    for (var k = 0; k < drop; k++) if (m.get(x, y - k, z) != null) return;
    for (var k = 0; k < drop - 1; k++) m.set(x, y - k, z, "iron_chain[axis=y]");
    m.set(x, y - drop + 1, z, "lantern[hanging=true]");
  }

  /** Moss and hanging roots where the bones have lain longest. */
  private void growth(Bone b) {
    var side = b.to().side();
    var v = m.dice.nextDouble(-b.size() * .8, b.size() * .8);
    var x = fl(b.at().x() + side.x() * v);
    var z = fl(b.at().z() + side.z() * v);
    var roll = m.dice.nextInt(10);
    var y = fl(Math.round(b.at().y() * 2) / 2.0);
    if (roll < 2
        && Shapes.AIR.equals(m.get(x, y, z))
        && !Shapes.thin(m.get(x, y - 1, z))
        && noise.at(x / 9.0, z / 9.0, 93) > .1) {
      m.set(x, y, z, "moss_carpet");
    }
    if (roll != 5) return;
    y -= 2;
    while (m.get(x, y, z) != null) y--;
    if (!Shapes.thin(m.get(x, y + 1, z))) m.fill(x, y, z, "hanging_roots");
  }
}
