package com.shepherdjerred.thestorm.landmarks.domain;

/** A point in the Skylands world, in blocks. */
public record Spot(double x, double y, double z) {

  public double distance(Spot other) {
    var dy = y - other.y;
    return Math.sqrt(flat(other) * flat(other) + dy * dy);
  }

  /** Distance on the ground. */
  public double flat(Spot other) {
    return Math.hypot(x - other.x, z - other.z);
  }

  public Spot plus(double dx, double dy, double dz) {
    return new Spot(x + dx, y + dy, z + dz);
  }
}
