package com.shepherdjerred.thestorm.skylands.domain.isles;

/** Packs a place in the world into one number. */
final class Cells {
  private static final long MASK = 0x3ffffffL;
  private static final int BELOW = 512;

  private Cells() {}

  static long key(int x, int y, int z) {
    return (x & MASK) << 38 | (z & MASK) << 12 | (y + BELOW);
  }

  static long key(Spot at) {
    return key(at.x(), at.y(), at.z());
  }

  static int x(long key) {
    return (int) (key >> 38);
  }

  static int y(long key) {
    return (int) (key & 4095) - BELOW;
  }

  static int z(long key) {
    return (int) (key << 26 >> 38);
  }

  static Spot spot(long key) {
    return new Spot(x(key), y(key), z(key));
  }

  /** The cell next to one. */
  static long beside(long key, Spot step) {
    return key(x(key) + step.x(), y(key) + step.y(), z(key) + step.z());
  }
}
