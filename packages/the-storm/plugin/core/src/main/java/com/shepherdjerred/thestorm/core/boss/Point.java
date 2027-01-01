package com.shepherdjerred.thestorm.core.boss;

/**
 * Where a boss or a fighter stands, in blocks.
 *
 * @param x east-west
 * @param y height
 * @param z north-south
 */
public record Point(double x, double y, double z) {

  public Point {
    if (!Double.isFinite(x) || !Double.isFinite(y) || !Double.isFinite(z)) {
      throw new IllegalArgumentException("coordinates must be finite numbers");
    }
  }

  public double distance(Point other) {
    var dx = x - other.x;
    var dy = y - other.y;
    var dz = z - other.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
}
