package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.List;
import org.jspecify.annotations.Nullable;

/** Village ground: a level square, and lots around it joined to it by paths. */
final class Villages {
  /** Half the width of the level square in the middle. */
  static final int SQUARE = 9;

  /** Everything within this of the middle belongs to the village. */
  static final int RESERVE = 46;

  /** How far a path looks for a neighbouring column it must not step up to. */
  private static final int TREAD = 4;

  private final Noise noise;
  private final List<Village> all;

  Villages(Noise noise, List<Village> all) {
    this.noise = noise;
    this.all = List.copyOf(all);
  }

  /**
   * @param lots nearest the square first
   */
  record Village(Site site, List<Lot> lots) {
    Village {
      lots = List.copyOf(lots);
    }

    boolean reaches(int x, int z, int margin) {
      return Math.abs(x - site.x()) <= RESERVE + margin
          && Math.abs(z - site.z()) <= RESERVE + margin;
    }
  }

  /**
   * One building plot: level ground {@code half} blocks either side of its middle.
   *
   * @param turn the way the door faces
   */
  record Lot(Spot at, int turn, int half) {
    boolean covers(int x, int z) {
      return Math.abs(x - at.x()) <= half && Math.abs(z - at.z()) <= half;
    }

    /** Just outside the door, where the path begins. */
    int doorX() {
      return at.x() + Turn.dx(turn) * (half + 2);
    }

    int doorZ() {
      return at.z() + Turn.dz(turn) * (half + 2);
    }
  }

  List<Village> all() {
    return all;
  }

  /** True within a distance of a village square, where tall growth is kept down. */
  boolean near(int x, int z, double within) {
    for (var v : all) {
      if (Math.hypot(x - v.site().x(), z - v.site().z()) < within) return true;
    }
    return false;
  }

  /** True where a village path runs: from each door to the square, bending a little. */
  boolean path(int x, int z) {
    for (var v : all) {
      if (v.reaches(x, z, 0) && (square(v.site(), x, z) || lane(v, x, z))) return true;
    }
    return false;
  }

  private boolean square(Site s, int x, int z) {
    var d = Math.hypot(x - s.x(), z - s.z());
    return d < SQUARE - 1 + 1.5 * noise.at(x / 5.0, z / 5.0, 90);
  }

  private boolean lane(Village v, int x, int z) {
    for (var l : v.lots()) {
      if (l.covers(x, z)) return false;
      if (lane(v.site(), l, x, z)) return true;
    }
    return false;
  }

  private boolean lane(Site s, Lot l, int x, int z) {
    double ax = l.doorX();
    double az = l.doorZ();
    var bx = s.x() - ax;
    var bz = s.z() - az;
    var len = Math.hypot(bx, bz);
    var t = ((x - ax) * bx + (z - az) * bz) / len;
    if (t < -2 || t > len) return false;
    var off = ((x - ax) * bz - (z - az) * bx) / len;
    var bend = 2.2 * noise.at(t / 11, l.at().x() * .37, 91) * Math.min(1, Math.max(0, t) / 6);
    return Math.abs(off - bend) < 1.6;
  }

  /**
   * Top of the path at a column: the ground, filled up where needed so that no step is higher than
   * one block.
   */
  int tread(Ground ground, Span s, int x, int z) {
    var out = s.top();
    for (var dx = -TREAD; dx <= TREAD; dx++) {
      for (var dz = -TREAD; dz <= TREAD; dz++) {
        var d = Math.abs(dx) + Math.abs(dz);
        if (d == 0 || d > TREAD || !path(x + dx, z + dz)) continue;
        var o = ground.span(s.island(), x + dx, z + dz);
        out = Math.max(out, height(o) - d);
      }
    }
    return out;
  }

  private static int height(@Nullable Span s) {
    return s == null ? Integer.MIN_VALUE / 2 : Math.max(s.top(), s.water());
  }
}
