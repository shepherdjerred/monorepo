package com.shepherdjerred.thestorm.spells.domain.lasting;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.util.List;
import java.util.OptionalDouble;

/**
 * Wallcrawl's climbing, like a spider's: walking into a wall carries the crawler up it, and
 * sneaking against it holds them in place.
 */
public final class Climb {

  /** How fast a crawler climbs, in blocks per tick (a ladder is 0.2). */
  public static final double SPEED = 0.2;

  /** How far in front of the crawler's centre to feel for a wall: half a body plus a little. */
  public static final double REACH = 0.45;

  /** The heights above the feet at which a wall is felt: at the shins and at the chest. */
  private static final List<Double> HEIGHTS = List.of(0.1, 1.0);

  private Climb() {}

  /**
   * The points in front of a crawler at {@code feet} facing {@code yaw} where a solid block means a
   * wall to climb.
   */
  public static List<Vec3> feelers(Vec3 feet, float yaw) {
    var ahead = Vec3.facing(yaw, 0).horizontal().normalized().times(REACH);
    return HEIGHTS.stream().map(up -> feet.plus(ahead).plus(Vec3.UP.times(up))).toList();
  }

  /**
   * The crawler's new upward speed, or empty to leave their movement alone.
   *
   * @param againstWall whether a feeler found a wall
   * @param sneaking whether they are sneaking (cling instead of climb)
   * @param upward their upward speed now
   */
  public static OptionalDouble upward(boolean againstWall, boolean sneaking, double upward) {
    if (!againstWall) {
      return OptionalDouble.empty();
    }
    return OptionalDouble.of(sneaking ? 0 : Math.max(upward, SPEED));
  }
}
