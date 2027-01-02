package com.shepherdjerred.thestorm.war.domain;

/** A place, or a movement, in blocks. */
public record Point(double x, double y, double z) {

  public Point plus(Point other) {
    return new Point(x + other.x, y + other.y, z + other.z);
  }

  public Point times(double factor) {
    return new Point(x * factor, y * factor, z * factor);
  }
}
