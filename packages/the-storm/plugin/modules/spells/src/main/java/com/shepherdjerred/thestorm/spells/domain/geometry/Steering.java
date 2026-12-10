package com.shepherdjerred.thestorm.spells.domain.geometry;

/** Where frightened creatures run to. */
public final class Steering {

  private Steering() {}

  /**
   * A point {@code distance} blocks from {@code creature}, straight away from {@code threat} along
   * the ground. A creature standing exactly on the threat runs east.
   */
  public static Vec3 awayFrom(Vec3 threat, Vec3 creature, double distance) {
    var away = creature.minus(threat).horizontal().normalized();
    var heading = away.equals(Vec3.ZERO) ? new Vec3(1, 0, 0) : away;
    return creature.plus(heading.times(distance));
  }
}
