package com.shepherdjerred.thestorm.skyplay.domain.race;

import java.util.OptionalDouble;

/**
 * A ring in the sky.
 *
 * @param center its middle
 * @param facing the way through it, one block long
 * @param radius from its middle to its edge
 */
public record Ring(Point center, Point facing, double radius) {

  /** How far {@code at} is past the ring; negative before it. */
  public double past(Point at) {
    return at.minus(center).dot(facing);
  }

  /**
   * How much of the way from {@code from} to {@code to} lies before the ring, if it leads through.
   */
  public OptionalDouble crossing(Point from, Point to) {
    var before = past(from);
    var after = past(to);
    if (before > 0 || after <= 0) {
      return OptionalDouble.empty();
    }
    var share = before / (before - after);
    var through = from.plus(to.minus(from).times(share));
    return through.distance(center) <= radius ? OptionalDouble.of(share) : OptionalDouble.empty();
  }
}
