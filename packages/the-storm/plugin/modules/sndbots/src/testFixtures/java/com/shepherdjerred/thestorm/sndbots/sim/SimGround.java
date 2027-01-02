package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;

/** What a sim body collides with, asked for each step it takes. */
interface SimGround {

  /**
   * How high {@code block} reaches over or under a body at {@code feet}, or negative infinity when
   * the body passes it by.
   */
  double top(BlockPos block, Vec3 feet);

  /** Whether {@code block} is beyond the walls of the world; below its floor is a fall instead. */
  boolean outside(BlockPos block);

  boolean water(BlockPos block);

  boolean climbable(BlockPos block);

  /** Whether a body at {@code feet} walks up a whole block into the cell {@code ahead}. */
  boolean stairAhead(Vec3 feet, BlockPos ahead);

  /** How far a body that fell {@code distance} is hurt for. */
  default double fell(double distance) {
    return distance;
  }

  /** The lowest height there are blocks at. */
  int bottom();
}
