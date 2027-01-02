package com.shepherdjerred.thestorm.sndbots.app.battle;

/** A point in the battle's world: where feet stand, or what eyes watch. */
public record Spot(double x, double y, double z) {

  public Spot {
    if (!Double.isFinite(x) || !Double.isFinite(y) || !Double.isFinite(z)) {
      throw new IllegalArgumentException("a spot needs finite coordinates");
    }
  }
}
