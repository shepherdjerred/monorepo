package com.shepherdjerred.thestorm.sndbots.domain.map;

/** What is true of every sprint leap, for those who plan around them. */
public final class LeapBounds {
  private static final float DIAGONAL = 1.4142f;

  /** Blocks of clear ground a leap needs behind it. */
  public static final double RUN_UP = LaunchData.RUN_UP;

  private LeapBounds() {}

  /** The fewest ticks a leap takes for each block it covers, {@code preparation} included. */
  public static float fewestTicksPerBlock(float preparation) {
    var fewest = Float.POSITIVE_INFINITY;
    for (var direction = 0; direction < Leaps.DIRECTIONS; direction++) {
      var diagonal = Leaps.dx(direction) != 0 && Leaps.dz(direction) != 0;
      for (var span = Leaps.SHORTEST; span <= Leaps.LONGEST; span++) {
        var blocks = span * (diagonal ? DIAGONAL : 1);
        fewest = Math.min(fewest, (Leaps.fewestTicks(direction, span) + preparation) / blocks);
      }
    }
    return fewest;
  }
}
