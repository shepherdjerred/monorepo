package com.shepherdjerred.thestorm.sndbots.domain.geom;

import java.util.function.Predicate;

/** The space a standing body takes up. */
public final class Capsule {
  /** Half a body's width, a hair inside so that one against a wall is not in it. */
  public static final double REACH = 0.299;

  private static final double HEIGHT = 1.799;
  private static final double SOLE = 0.001;

  private Capsule() {}

  /** Whether every cell a body with its feet at {@code feet} is in passes {@code test}. */
  public static boolean within(Vec3 feet, Predicate<BlockPos> test) {
    var low = BlockPos.of(feet.plus(-REACH, SOLE, -REACH));
    var high = BlockPos.of(feet.plus(REACH, HEIGHT, REACH));
    for (var x = low.x(); x <= high.x(); x++)
      for (var y = low.y(); y <= high.y(); y++)
        for (var z = low.z(); z <= high.z(); z++)
          if (!test.test(new BlockPos(x, y, z))) return false;
    return true;
  }
}
