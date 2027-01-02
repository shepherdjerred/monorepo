package com.shepherdjerred.thestorm.skylands.domain.isles;

import org.jspecify.annotations.Nullable;

/**
 * One reserved structure.
 *
 * @param lands the islands it stands on
 * @param line from its origin to its far end, which is the origin again unless it spans a gap
 */
public record Site(Kind kind, Lands lands, Line line, Stand stand) {
  /**
   * @param other the island at the far end, for structures that cross a gap
   */
  record Lands(Island host, @Nullable Island other) {}

  record Line(Spot from, Spot to) {}

  /**
   * @param turn clockwise quarter turns from facing south
   * @param floor for a building, the height of the ground it stands on or hangs under; for a
   *     structure that crosses a gap, 1 for a broken bridge and otherwise 0
   */
  record Stand(int turn, int floor, long seed) {}

  Island host() {
    return lands.host();
  }

  @Nullable Island other() {
    return lands.other();
  }

  /** Whether it is shaped for the gap between two islands. */
  boolean spans() {
    return lands.other() != null;
  }

  int x() {
    return line.from().x();
  }

  int y() {
    return line.from().y();
  }

  int z() {
    return line.from().z();
  }

  int ex() {
    return line.to().x();
  }

  int ey() {
    return line.to().y();
  }

  int ez() {
    return line.to().z();
  }

  int turn() {
    return stand.turn();
  }

  int floor() {
    return stand.floor();
  }

  long seed() {
    return stand.seed();
  }

  double low() {
    return Math.min(y(), ey()) - kind.down();
  }

  double high() {
    return Math.max(y(), ey()) + kind.up();
  }

  /**
   * Horizontal distance from the line between the two ends, or from the origin. Edge pieces reach
   * outward.
   */
  double away(double px, double pz) {
    double ax = x();
    double az = z();
    double dx = ex() - ax;
    double dz = ez() - az;
    if (kind.mount() == Kind.Mount.EDGE) {
      var out = Math.max(0, kind.out() - kind.radius());
      dx = Turn.dx(turn()) * out;
      dz = Turn.dz(turn()) * out;
    }
    var len = dx * dx + dz * dz;
    var t = len == 0 ? 0 : Math.clamp(((px - ax) * dx + (pz - az) * dz) / len, 0, 1);
    return Math.hypot(px - ax - t * dx, pz - az - t * dz);
  }
}
