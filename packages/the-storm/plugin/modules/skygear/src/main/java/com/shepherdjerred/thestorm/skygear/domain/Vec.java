package com.shepherdjerred.thestorm.skygear.domain;

/** A position or a movement, in blocks. */
public record Vec(double x, double y, double z) {

  public Vec minus(Vec other) {
    return new Vec(x - other.x, y - other.y, z - other.z);
  }

  public Vec times(double factor) {
    return new Vec(x * factor, y * factor, z * factor);
  }

  public double length() {
    return Math.sqrt(x * x + y * y + z * z);
  }
}
