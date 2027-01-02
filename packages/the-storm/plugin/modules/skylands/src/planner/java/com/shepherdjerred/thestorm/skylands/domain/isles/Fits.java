package com.shepherdjerred.thestorm.skylands.domain.isles;

import static com.shepherdjerred.thestorm.skylands.domain.isles.Noise.lerp;

/** Whether a structure has room, and ground it can stand on. */
final class Fits {
  /** The height difference of ground that is not all there. */
  static final int BROKEN = 999;

  private final Draft draft;

  Fits(Draft draft) {
    this.draft = draft;
  }

  /** Least distance on the map between two of a kind, however far apart they are in height. */
  static int apart(Kind kind) {
    if (kind == Kind.GREAT_BRIDGE) return 0;
    if (kind.landmark()) return 320;
    if (kind == Kind.LANTERN_CAIRN) return 90;
    return kind.find() ? 150 : 200;
  }

  /** Height difference across a circle of ground. */
  int calm(Island i, Spot at, double r) {
    var low = Integer.MAX_VALUE;
    var high = Integer.MIN_VALUE;
    for (var k = 0; k < 8; k++) {
      var a = k * Math.PI / 4;
      var s = draft.span(i, at.x() + Math.cos(a) * r, at.z() + Math.sin(a) * r);
      if (s == null) return BROKEN;
      low = Math.min(low, s.top());
      high = Math.max(high, s.top());
    }
    return high - low;
  }

  boolean tooNear(Kind kind, int x, int z) {
    for (var s : draft.sites) {
      if (s.kind() == kind && Math.hypot(s.x() - x, s.z() - z) < apart(kind)) return true;
    }
    return false;
  }

  /** Whether another structure stands within a distance of a new one. */
  boolean crowded(Site s, double gap) {
    for (var o : draft.sites) {
      if (o.low() > s.high() + 14 || s.low() > o.high() + 14) continue;
      var small = o.kind().find() || s.kind().find();
      var room = s.kind().radius() + o.kind().radius() + (small ? Math.min(gap, 62) : gap);
      if (near(s, o, room)) return true;
    }
    return false;
  }

  private static boolean near(Site s, Site o, double room) {
    if (s.x() == s.ex() && s.z() == s.ez()) return o.away(s.x(), s.z()) < room;
    for (var t = 0; t <= 8; t++) {
      var x = lerp(s.x(), s.ex(), t / 8.0);
      var z = lerp(s.z(), s.ez(), t / 8.0);
      if (o.away(x, z) < room) return true;
    }
    return false;
  }

  /** Whether other ground stands between the two ends of a structure that crosses a gap. */
  boolean blocked(Site s) {
    for (var t = 0; t <= 40; t++) {
      for (var side = -1; side <= 1; side++) {
        var x = Noise.fl(lerp(s.x(), s.ex(), t / 40.0)) + side * s.kind().radius();
        var z = Noise.fl(lerp(s.z(), s.ez(), t / 40.0)) + side * s.kind().radius();
        for (var c : draft.ground.column(x, z)) {
          if (c.island() != s.host()
              && c.island() != s.other()
              && c.bottom() < s.high()
              && c.top() > s.low()) return true;
        }
      }
    }
    return false;
  }
}
