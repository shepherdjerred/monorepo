package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.List;

/**
 * One floating island. Only the planner changes an island, while it lays out the world; one that
 * has been read from a plan never changes again.
 */
final class Island {
  /** The outlines and profiles there are. A land is one of the large islands. */
  enum Shape {
    MESA,
    PEAK,
    CRATER,
    SPIRE,
    SHARD,
    LAND,
    RIDGE,
    SLAB,
    CRESCENT,
    SPLIT
  }

  final Shape shape;
  final long seed;
  final List<Plot> plots = new ArrayList<>(0);
  final List<Quay> quays = new ArrayList<>(0);

  /** Unique and stable: some of what grows here is rolled from it. */
  int id;

  double x;
  double y;
  double z;
  double r;

  /** How much longer than wide it is, and the direction it is stretched in. */
  double elong = 1;

  double cos = 1;
  double sin;

  /** How far the ground rises above y, and the rock reaches below it. */
  double height;

  double depth;
  Family family = Family.TEMPERATE;
  List<IsleBiome> biomes = List.of();

  /** Its lakes are lava. */
  boolean lava;

  Island(Shape shape, long seed) {
    this.shape = shape;
    this.seed = seed;
  }

  boolean land() {
    return shape == Shape.LAND;
  }

  /** Offset into the noise, so that islands beside each other do not match. */
  double offset() {
    return (seed >>> 12 & 1023) * 3.1;
  }

  /** True when no column between these bounds can belong to it. */
  boolean outside(BlockChunk c, int margin) {
    return x + r < c.x0() - margin
        || x - r > c.x0() + 16 + margin
        || z + r < c.z0() - margin
        || z - r > c.z0() + 16 + margin;
  }
}
