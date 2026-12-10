package com.shepherdjerred.thestorm.spells.domain.geometry;

/**
 * How a projectile glances off a warded body (Repel): its velocity is mirrored off the body's
 * surface at the point of impact, so it flies away from the body, and loses some speed. A
 * projectile already moving away keeps going.
 */
public final class Glance {

  private Glance() {}

  /**
   * The velocity of a projectile moving at {@code velocity} that strikes the body centred at {@code
   * body} at {@code impact}, after glancing off, keeping {@code keep} (0..1) of its speed.
   */
  public static Vec3 off(Vec3 velocity, Vec3 body, Vec3 impact, double keep) {
    if (keep < 0 || keep > 1) {
      throw new IllegalArgumentException("keep must be 0..1: " + keep);
    }
    var outward = impact.minus(body).horizontal().normalized();
    if (outward.length() == 0) {
      outward = velocity.horizontal().normalized().times(-1);
    }
    var into = velocity.x() * outward.x() + velocity.y() * outward.y() + velocity.z() * outward.z();
    var mirrored = into < 0 ? velocity.minus(outward.times(2 * into)) : velocity;
    return mirrored.times(keep);
  }
}
