package com.shepherdjerred.thestorm.skylands.domain.isles;

/** A box of blocks, both corners included. */
public record Bounds(Spot low, Spot high) {
  /** The box between any two opposite corners. */
  static Bounds of(Spot a, Spot b) {
    return new Bounds(
        new Spot(Math.min(a.x(), b.x()), Math.min(a.y(), b.y()), Math.min(a.z(), b.z())),
        new Spot(Math.max(a.x(), b.x()), Math.max(a.y(), b.y()), Math.max(a.z(), b.z())));
  }

  boolean holds(Bounds o) {
    return low.x() <= o.low.x()
        && low.y() <= o.low.y()
        && low.z() <= o.low.z()
        && high.x() >= o.high.x()
        && high.y() >= o.high.y()
        && high.z() >= o.high.z();
  }

  boolean touches(BlockChunk c) {
    return low.x() <= c.x0() + 15
        && high.x() >= c.x0()
        && low.z() <= c.z0() + 15
        && high.z() >= c.z0();
  }
}
