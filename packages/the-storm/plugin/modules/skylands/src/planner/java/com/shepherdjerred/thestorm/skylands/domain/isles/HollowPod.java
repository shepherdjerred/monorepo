package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.fl;

/**
 * The hollow pod of a beanstalk: a round room with a copper porthole, somebody's bed, and the
 * reward.
 */
final class HollowPod {
  private static final String COPPER = "waxed_cut_copper";

  private final Stalk stalk;
  private final Model m;

  /** The middle of its floor. */
  private final int cx;

  private final int y;
  private final int cz;

  /** The quarter turn away from the stalk, and its step. */
  private final int turn;

  private final int ox;
  private final int oz;

  HollowPod(Stalk stalk, double height) {
    this.stalk = stalk;
    m = stalk.m;
    y = (int) Math.round(height);
    turn = Frame.toward(Math.cos(stalk.angle(y)), Math.sin(stalk.angle(y)));
    ox = Turn.dx(turn);
    oz = Turn.dz(turn);
    var ring = stalk.ring(y, Stalk.OUT - .6);
    cx = fl(ring.x()) + ox * 5;
    cz = fl(ring.z()) + oz * 5;
  }

  void build() {
    for (var dy = -7; dy <= 9; dy++) layer(dy);
    hall();
    reward();
    porthole();
    bed();
    lamp();
    var top = new Vec(cx + .5, y + 8, cz + .5);
    m.limb(new Model.Limb(top, stalk.axis(y + 13), .9, 1.1), stalk::stem);
  }

  private void layer(int dy) {
    var f = (dy - 1) / (dy < 1 ? 7.4 : 7.6);
    var r = 5.3 * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(f), 2.2)), .5);
    for (var dx = -6; dx <= 6; dx++) {
      for (var dz = -6; dz <= 6; dz++) {
        var d = Math.hypot(dx, dz);
        if (d > r) continue;
        var room = dy >= 0 && dy <= 4 && d < r - 1.15;
        m.set(cx + dx, y + dy, cz + dz, room ? Shapes.AIR : wall(dx, dy, dz));
      }
    }
  }

  private static String wall(int dx, int dy, int dz) {
    return dy == -1 && Math.hypot(dx, dz) < 3.6 ? "moss_block" : rind(dx, dz);
  }

  private static String rind(int dx, int dz) {
    return Math.sin(Math.atan2(dz, dx) * 6) > .55 ? "melon" : "lime_terracotta";
  }

  /** The way in from the runner. */
  private void hall() {
    for (var q = 3; q <= 7; q++) {
      for (var v = -1; v <= 1; v++) hall(q, v);
    }
  }

  /**
   * @param q steps from the middle of the pod toward the stalk
   * @param v steps aside
   */
  private void hall(int q, int v) {
    var x = cx - ox * q - oz * v;
    var z = cz - oz * q + ox * v;
    var b = m.get(x, y - 1, z);
    if (q > 5 && !Shapes.thin(b)) {
      stalk.gate(x, y, z);
      return;
    }
    if (b == null || Shapes.thin(b) || b.contains("leaves")) m.set(x, y - 1, z, "moss_block");
    if (v == 0) m.clear(x, y, z, 2);
    else if (q > 5) stalk.gate(x, y, z);
  }

  private String back() {
    return Turn.COMPASS.get((turn + 2) % 4);
  }

  private void reward() {
    m.set(cx + ox * 2, y, cz + oz * 2, COPPER);
    var vault = "vault[facing=" + back() + ",ominous=false,vault_state=active]";
    m.set(cx + ox * 2, y + 1, cz + oz * 2, vault);
  }

  /** Steps along the wall with the porthole; the bed stands at the other. */
  private int px() {
    return ox == 0 ? hand() : 0;
  }

  private int pz() {
    return ox == 0 ? 0 : hand();
  }

  private int hand() {
    return stalk.turn > 0 ? 1 : -1;
  }

  private void porthole() {
    for (var a = -1; a <= 1; a++) {
      for (var b = -1; b <= 1; b++) {
        var middle = a == 0 && b == 0;
        pane(3, a, b, Shapes.AIR);
        pane(4, a, b, middle ? "glass" : COPPER);
        if (middle) pane(5, a, b, Shapes.AIR);
        else if (a == 0 || b == 0) pane(5, a, b, COPPER);
      }
    }
  }

  private void pane(int out, int along, int up, String block) {
    m.set(cx + px() * out + ox * along, y + 2 + up, cz + pz() * out + oz * along, block);
  }

  private void bed() {
    var x = cx - px() * 2;
    var z = cz - pz() * 2;
    m.set(x, y, z, "green_bed[facing=" + back() + ",part=head]");
    m.set(x + ox, y, z + oz, "green_bed[facing=" + back() + ",part=foot]");
    m.set(x - ox, y, z - oz, "decorated_pot[facing=" + back() + "]");
  }

  private void lamp() {
    for (var q = 5; q < 9; q++) {
      if (Shapes.thin(m.get(cx, y + q, cz))) continue;
      m.set(cx, y + q - 1, cz, "lantern[hanging=true]");
      return;
    }
  }
}
