package com.shepherdjerred.thestorm.arena.domain.boss;

import com.shepherdjerred.thestorm.arena.domain.geometry.Point;

/** Pure geometry and multiplier rules for Colosseum's 8 unique boss mechanics. */
public final class BossMechanicRules {

  public static final double STUNNED_DAMAGE_MULTIPLIER = 1.5;
  public static final double EXPOSED_DAMAGE_MULTIPLIER = 1.4;
  public static final double JUMP_CLEARANCE_Y = 0.65;
  public static final double RING_BAND_HALF_WIDTH = 1.15;
  public static final double CORRIDOR_HALF_WIDTH = 1.6;

  private BossMechanicRules() {}

  /**
   * Whether a fighter at {@code target} is hit by an expanding ground shockwave centered at {@code
   * origin} with radius {@code ringRadius}. Jumping at least {@link #JUMP_CLEARANCE_Y} above the
   * origin clears the ring cleanly.
   */
  public static boolean hitByShockwaveRing(Point origin, Point target, double ringRadius) {
    if (target.y() >= origin.y() + JUMP_CLEARANCE_Y) {
      return false;
    }
    var dx = target.x() - origin.x();
    var dz = target.z() - origin.z();
    var distance = Math.hypot(dx, dz);
    return Math.abs(distance - ringRadius) <= RING_BAND_HALF_WIDTH;
  }

  public record Beam(Point origin, double dirX, double dirZ, double length) {}

  /** Whether {@code target} stands inside a horizontal {@code beam} corridor. */
  public static boolean hitBySonicCorridor(Beam beam, Point target) {
    var norm = Math.hypot(beam.dirX(), beam.dirZ());
    if (norm < 1e-6) {
      return false;
    }
    var ux = beam.dirX() / norm;
    var uz = beam.dirZ() / norm;
    var rx = target.x() - beam.origin().x();
    var rz = target.z() - beam.origin().z();
    var along = rx * ux + rz * uz;
    if (along < 0.0 || along > beam.length()) {
      return false;
    }
    var perp = Math.abs(rz * ux - rx * uz);
    return perp <= CORRIDOR_HALF_WIDTH && Math.abs(target.y() - beam.origin().y()) <= 3.0;
  }

  /** Whether a fighter at {@code target} is grounded inside a Root Snare circle. */
  public static boolean hitByRootSnare(Point snareOrigin, Point target, double radius) {
    if (target.y() >= snareOrigin.y() + JUMP_CLEARANCE_Y) {
      return false;
    }
    var dx = target.x() - snareOrigin.x();
    var dz = target.z() - snareOrigin.z();
    return dx * dx + dz * dz <= radius * radius;
  }
}
