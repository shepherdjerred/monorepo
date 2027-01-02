package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.live.Pilot;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;

/**
 * What a bot makes of a goal that could not be walked to a moment ago, and has moved since to where
 * it can: an enemy at a door is in and out of reach all the time, and the bot would only run to and
 * fro. If the goal is where it was, or the ground about it has changed, a way has opened and there
 * is nothing to doubt.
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

  /** How far round a goal the ground matters. */
  private static final int ROUND = 8;

  private Vec3 lost = Vec3.ZERO;
  private long revision;
  private long until = Long.MIN_VALUE;

  /** {@code goal} cannot be walked to at {@code tick}, over {@code blocks}. */
  void lose(Vec3 goal, BlockView blocks, long tick) {
    lost = goal;
    revision = blocks.revision();
    until = tick + TICKS;
  }

  /** Whether the bot of {@code scene} had better not set off for {@code goal} yet. */
  boolean about(Vec3 goal, Pilot.Scene scene) {
    var moved = goal.distance(lost);
    return scene.tick() < until
        && moved > STILL
        && moved <= ELSEWHERE
        && goal.distance(scene.self().pos()) > UPON
        && !changed(scene.blocks(), BlockPos.of(goal));
  }

  private boolean changed(BlockView blocks, BlockPos goal) {
    return blocks.changedSince(
        revision, goal.offset(-ROUND, -ROUND, -ROUND), goal.offset(ROUND, ROUND, ROUND));
  }
}
