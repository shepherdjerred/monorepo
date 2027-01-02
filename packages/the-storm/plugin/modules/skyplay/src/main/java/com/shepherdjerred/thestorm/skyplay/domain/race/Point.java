package com.shepherdjerred.thestorm.skyplay.domain.race;

/** A point or a direction in the world. */
public record Point(double x, double y, double z) {

  public Point plus(Point other) {
    return new Point(x + other.x, y + other.y, z + other.z);
  }

  public Point minus(Point other) {
    return new Point(x - other.x, y - other.y, z - other.z);
  }

  public Point times(double factor) {
    return new Point(x * factor, y * factor, z * factor);
  }

  public double dot(Point other) {
    return x * other.x + y * other.y + z * other.z;
  }

  public double length() {
    return Math.sqrt(dot(this));
  }

  public double distance(Point other) {
    return minus(other).length();
  }

  /** The same direction, one block long. */
  public Point unit() {
    var length = length();
    if (length == 0) {
      throw new IllegalArgumentException("nowhere has no direction");
    }
    return times(1 / length);
  }

  /** The distance from here to the nearest point between {@code from} and {@code to}. */
  double distance(Point from, Point to) {
    var along = to.minus(from);
    var length = along.dot(along);
    var share = length == 0 ? 0 : Math.clamp(minus(from).dot(along) / length, 0, 1);
    return distance(from.plus(along.times(share)));
  }
}
