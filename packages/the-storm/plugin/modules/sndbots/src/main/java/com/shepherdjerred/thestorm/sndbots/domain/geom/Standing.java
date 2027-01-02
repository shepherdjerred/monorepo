package com.shepherdjerred.thestorm.sndbots.domain.geom;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

/**
 * Whether a body stands on something: whether any part of its feet rests on the top of a block, as
 * high as that block really is.
 */
public final class Standing {

  /** A body this little above the ground stands on it. */
  private static final double REACH = 0.05;

  /** Rounding: a wall a body touches does not hold it up, and ground it has sunk into does. */
  private static final double EPSILON = 0.001;

  /**
   * Fences and walls reach up out of their own cell, so what holds a body up may be in the next.
   */
  private static final int TALLEST = 2;

  private static final double HALF_WIDTH = AABB.PLAYER_HALF_WIDTH - EPSILON;

  private Standing() {}

  /**
   * Whether a body at {@code feet} stands on a block.
   *
   * @param boxes what a body bumps into in each cell, measured from the cell's corner
   */
  public static boolean on(Vec3 feet, Function<BlockPos, List<AABB>> boxes) {
    var low = BlockPos.of(feet.plus(-HALF_WIDTH, -REACH, -HALF_WIDTH));
    var high = BlockPos.of(feet.plus(HALF_WIDTH, EPSILON, HALF_WIDTH));
    for (var x = low.x(); x <= high.x(); x++) {
      for (var z = low.z(); z <= high.z(); z++) {
        for (var y = high.y(); y > low.y() - TALLEST; y--) {
          var cell = new BlockPos(x, y, z);
          var from = feet.minus(new Vec3(x, y, z));
          if (boxes.apply(cell).stream().anyMatch(box -> holds(box, from))) return true;
        }
      }
    }
    return false;
  }

  /**
   * The cells whose blocks a body at {@code feet} may be standing on. For one at half a block's
   * height that is a slab or, a cell lower, a fence.
   */
  public static List<BlockPos> under(Vec3 feet) {
    var low = BlockPos.of(feet.plus(-HALF_WIDTH, -REACH, -HALF_WIDTH));
    var high = BlockPos.of(feet.plus(HALF_WIDTH, -REACH, HALF_WIDTH));
    var halfway = feet.y() - Math.floor(feet.y());
    var bottom = halfway > REACH && halfway < 1 - REACH ? low.y() - 1 : low.y();
    var cells = new ArrayList<BlockPos>();
    for (var x = low.x(); x <= high.x(); x++) {
      for (var z = low.z(); z <= high.z(); z++) {
        for (var y = bottom; y <= low.y(); y++) cells.add(new BlockPos(x, y, z));
      }
    }
    return List.copyOf(cells);
  }

  private static boolean holds(AABB box, Vec3 feet) {
    return box.max().y() <= feet.y() + EPSILON
        && box.max().y() >= feet.y() - REACH
        && under(feet.x(), box.min().x(), box.max().x())
        && under(feet.z(), box.min().z(), box.max().z());
  }

  private static boolean under(double middle, double low, double high) {
    return middle + HALF_WIDTH > low && middle - HALF_WIDTH < high;
  }
}
