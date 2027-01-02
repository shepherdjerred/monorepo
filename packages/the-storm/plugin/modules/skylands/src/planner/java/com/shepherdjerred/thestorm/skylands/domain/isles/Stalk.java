package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;
import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.smooth;

import java.util.HashSet;
import java.util.Set;

/** The course of a giant beanstalk, and what every part of it is made of. */
final class Stalk {
  /** The runner lies between these distances from the middle of the stalk. */
  static final double IN = 5;

  static final double OUT = 8.3;

  /** How far the tip grows past the shelf. */
  static final int PAST = 11;

  final Model m;
  final Noise noise;

  /** Cells of the vines that somebody may climb. Nothing later may take them. */
  final Set<Long> vines = new HashSet<>();

  /** East-west and north-south part of the direction toward the shelf. */
  final double ix;

  final double iz;
  final double facing;

  /** The way round that it winds: 1 or -1. */
  final double turn;

  /** Climb in one full turn of the runner. */
  final double pitch;

  final double phase;

  /** Where the runner lands. */
  final Vec goal;

  final double top;
  private final double lean;

  Stalk(Model m) {
    this.m = m;
    noise = m.noise;
    var s = m.site;
    var d = Math.hypot(s.ex() - s.x(), s.ez() - s.z());
    ix = (s.ex() - s.x()) / d;
    iz = (s.ez() - s.z()) / d;
    turn = m.dice.nextBoolean() ? 1 : -1;
    pitch = m.dice.nextDouble(14.5, 17.5);
    lean = m.dice.nextDouble(3, 5.5);
    phase = m.dice.nextDouble(6.28);
    facing = Math.atan2(iz, ix);
    goal = goal();
    top = goal.y();
  }

  private Vec goal() {
    var s = m.site;
    var in = 4;
    while (in > 0 && m.top(true, fl(s.ex() + ix * in), fl(s.ez() + iz * in)) < 0) in--;
    var x = fl(s.ex() + ix * in);
    var z = fl(s.ez() + iz * in);
    return new Vec(x + .5, Math.max(m.top(true, x, z), s.ey() - 1) + 1, z + .5);
  }

  int foot() {
    return m.site.y();
  }

  /** The middle of the stalk. It swings out from under the shelf, wandering as it goes. */
  Vec axis(double y) {
    var s = m.site;
    var t = Math.clamp((y - s.y()) / (top - s.y()), 0, 1);
    var out = 7.5 * smooth(t * 2.2);
    var sway = lean * smooth(t * 6) * smooth((1 - t) * 3.2);
    var a = phase + t * 10;
    var px = s.x() + .5 - ix * out + Math.cos(a) * sway;
    var pz = s.z() + .5 - iz * out + Math.sin(a) * sway;
    var over = Math.max(0, y - top);
    return new Vec(px + ix * over * over * .06, y, pz + iz * over * over * .06);
  }

  /** Which way from the axis the runner lies at a height. It ends facing the shelf. */
  double angle(double y) {
    return facing + turn * (y - top) * 2 * Math.PI / pitch;
  }

  Vec ring(double y, double r) {
    var c = axis(y);
    var a = angle(y);
    return new Vec(c.x() + Math.cos(a) * r, y, c.z() + Math.sin(a) * r);
  }

  String stem(int x, int y, int z) {
    return noise.at(x / 4.0, y / 4.0, z / 4.0, 96) > -.2 ? "lime_terracotta" : "green_terracotta";
  }

  String leaves(int x, int y, int z) {
    return noise.unit(x, y, z, 98) < .05
        ? "flowering_azalea_leaves[persistent=true]"
        : "azalea_leaves[persistent=true]";
  }

  boolean vine(int x, int y, int z) {
    return vines.contains(Cells.key(x, y, z));
  }

  /** Makes room, but never where the vines are. */
  void open(int x, int y, int z, int height) {
    for (var k = 0; k < height; k++) if (!vine(x, y + k, z)) m.set(x, y + k, z, Shapes.AIR);
  }

  /** Opens the leafy edge of the runner where something joins it. */
  void gate(int x, int y, int z) {
    for (var k = 0; k < 3; k++) {
      var b = m.get(x, y + k, z);
      if (b == null || b.contains("leaves")) m.set(x, y + k, z, Shapes.AIR);
    }
  }
}
