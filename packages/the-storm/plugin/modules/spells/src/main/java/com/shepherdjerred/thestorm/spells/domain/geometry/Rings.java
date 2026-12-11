package com.shepherdjerred.thestorm.spells.domain.geometry;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/**
 * Round shapes for the big area spells: a ring of blocks (Inferno), bands of a shockwave rolling
 * outward (Seismic Wave) and how a blast weakens with distance (Meteor, Singularity).
 */
public final class Rings {

  private static final double HALF_BLOCK = 0.5;

  private Rings() {}

  /**
   * The block positions on a horizontal ring of {@code radius} around {@code centre}, at its
   * height: every block whose centre lies within half a block of the ring, going round once.
   */
  public static List<BlockPos> circle(BlockPos centre, int radius) {
    if (radius < 1) {
      throw new IllegalArgumentException("a ring needs a radius: " + radius);
    }
    var ring = new ArrayList<BlockPos>();
    for (var dx = -radius - 1; dx <= radius + 1; dx++) {
      for (var dz = -radius - 1; dz <= radius + 1; dz++) {
        var distance = Math.hypot(dx, dz);
        if (distance >= radius - HALF_BLOCK && distance < radius + HALF_BLOCK) {
          ring.add(centre.offset(dx, 0, dz));
        }
      }
    }
    ring.sort(
        Comparator.comparingDouble(
            (BlockPos pos) -> Math.atan2(pos.z() - centre.z(), pos.x() - centre.x())));
    return ring;
  }

  /**
   * A band of a round area, by horizontal distance from its centre.
   *
   * @param inner where it starts, inclusive
   * @param outer where it ends, inclusive
   */
  public record Band(double inner, double outer) {
    public Band {
      if (inner < 0 || outer < inner) {
        throw new IllegalArgumentException("a band runs outward: " + inner + ".." + outer);
      }
    }

    /** True when {@code point} lies in this band around {@code centre}, ignoring height. */
    public boolean contains(Vec3 centre, Vec3 point) {
      var distance = point.minus(centre).horizontal().length();
      return distance >= inner && distance <= outer;
    }
  }

  /**
   * The band wave {@code wave} (0 first) of {@code waves} sweeps when a shockwave of {@code radius}
   * rolls outward in equal steps: the first covers the centre, the last reaches the rim.
   */
  public static Band wave(int wave, int waves, double radius) {
    if (waves < 1 || wave < 0 || wave >= waves || !(radius > 0)) {
      throw new IllegalArgumentException("wave " + wave + " of " + waves + " in " + radius);
    }
    var step = radius / waves;
    return new Band(wave * step, (wave + 1) * step);
  }

  /**
   * What a blast of {@code max} at its centre deals {@code distance} away, falling off evenly to
   * {@code min} at {@code radius}; zero beyond the radius.
   */
  public static double falloff(double distance, double radius, double max, double min) {
    if (!(radius > 0) || min < 0 || max < min) {
      throw new IllegalArgumentException("a blast needs a radius and max >= min >= 0");
    }
    if (distance > radius) {
      return 0;
    }
    var near = 1 - Math.max(0, distance) / radius;
    return min + (max - min) * near;
  }
}
