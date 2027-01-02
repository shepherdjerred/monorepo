package com.shepherdjerred.thestorm.skylands.domain.isles;

/** A box of blocks, both corners included. */
record Bounds(Spot low, Spot high) {
  /** The box between any two opposite corners. */
  static Bounds of(Spot a, Spot b) {
    return new Bounds(
        new Spot(Math.min(a.x(), b.x()), Math.min(a.y(), b.y()), Math.min(a.z(), b.z())),
        new Spot(Math.max(a.x(), b.x()), Math.max(a.y(), b.y()), Math.max(a.z(), b.z())));
  }

  boolean touches(BlockChunk c) {
    return low.x() <= c.x0() + 15
        && high.x() >= c.x0()
        && low.z() <= c.z0() + 15
        && high.z() >= c.z0();
  }
}
