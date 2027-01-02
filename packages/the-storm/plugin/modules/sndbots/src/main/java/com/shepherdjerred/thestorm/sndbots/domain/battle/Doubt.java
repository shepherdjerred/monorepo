package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;

/**
 * What a bot makes of a goal that could not be walked to a moment ago, and has moved since to where
 * it can: an enemy at a door is in and out of reach all the time, and the bot would only run to and
 * fro. If ground has opened and the goal is where it was, there is nothing to doubt.
 */
final class Doubt {
  /** How long a goal has to stay in reach. */
  static final long TICKS = 100;

  /** A goal that has moved less than this is where it was. */
  private static final double STILL = 2;

  /** One that has moved further than this is another. */
  private static final double ELSEWHERE = 10;

  /** One this near the bot is not worth turning back from. */
  private static final double UPON = 6;

  private Vec3 lost = Vec3.ZERO;
  private long until = Long.MIN_VALUE;

  /** {@code goal} cannot be walked to at {@code tick}. */
  void lose(Vec3 goal, long tick) {
    lost = goal;
    until = tick + TICKS;
  }

  /** Whether a bot at {@code feet} had better not set off for {@code goal} yet. */
  boolean about(Vec3 goal, Vec3 feet, long tick) {
    var moved = goal.distance(lost);
    return tick < until && moved > STILL && moved <= ELSEWHERE && goal.distance(feet) > UPON;
  }
}
