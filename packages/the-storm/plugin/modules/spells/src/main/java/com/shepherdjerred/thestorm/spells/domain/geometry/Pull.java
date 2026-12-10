package com.shepherdjerred.thestorm.spells.domain.geometry;

import java.util.ArrayList;
import java.util.List;
import java.util.random.RandomGenerator;

/** Velocities that drag creatures toward a point or spin them around it, and scattered landings. */
public final class Pull {

  /** Closer than this a creature counts as at the centre and is not dragged further. */
  private static final double SETTLED = 0.5;

  private Pull() {}

  /**
   * A drag from {@code point} toward {@code centre} at {@code strength} blocks per tick, slowing as
   * it arrives so it never overshoots.
   */
  public static Vec3 toward(Vec3 centre, Vec3 point, double strength) {
    var offset = centre.minus(point);
    var distance = offset.length();
    if (distance < SETTLED) {
      return Vec3.ZERO;
    }
    return offset.normalized().times(Math.min(strength, distance / 2));
  }

  /**
   * How a swirl moves a creature, in blocks per tick.
   *
   * @param sideways around the axis, anticlockwise seen from above
   * @param inward toward the axis
   * @param lift upward; negative sinks
   */
  public record Spin(double sideways, double inward, double lift) {}

  /**
   * A ring of horizontal distances.
   *
   * @param min the nearest
   * @param max the farthest
   */
  public record Ring(double min, double max) {
    public Ring {
      if (min < 0 || max < min) {
        throw new IllegalArgumentException("a ring needs 0 <= min <= max: " + min + ", " + max);
      }
    }
  }

  /** A spin around {@code centre}'s vertical axis for a creature at {@code point}. */
  public static Vec3 swirl(Vec3 centre, Vec3 point, Spin spin) {
    var out = point.minus(centre).horizontal();
    var sideways = new Vec3(-out.z(), 0, out.x()).normalized().times(spin.sideways());
    var in = out.length() < SETTLED ? Vec3.ZERO : out.normalized().times(-spin.inward());
    return sideways.plus(in).plus(Vec3.UP.times(spin.lift()));
  }

  /**
   * {@code count} points around {@code origin} at a horizontal distance within {@code ring}, in
   * random directions, at {@code origin}'s height, for Displace to try in turn.
   */
  public static List<Vec3> scatter(Vec3 origin, Ring ring, int count, RandomGenerator random) {
    var points = new ArrayList<Vec3>();
    for (var index = 0; index < count; index++) {
      var angle = random.nextDouble(2 * Math.PI);
      var distance =
          ring.max() > ring.min() ? random.nextDouble(ring.min(), ring.max()) : ring.min();
      points.add(origin.plus(new Vec3(Math.cos(angle) * distance, 0, Math.sin(angle) * distance)));
    }
    return points;
  }
}
