package com.shepherdjerred.thestorm.sndbots.domain.work;

import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;

/** Which shapes of block there is a point in breaking, and room to build in. */
public final class Diggable {

  private Diggable() {}

  /** Whether {@code shape} is in the way and breaking it would clear it; lava and fire are not. */
  public static boolean breakable(BlockShape shape) {
    return shape.blocksMovement() && shape != BlockShape.HAZARD;
  }

  /** Whether a block could go where {@code shape} is. */
  public static boolean open(BlockShape shape) {
    return shape == BlockShape.PASSABLE || shape.swim();
  }
}
