package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.Lcg48;

/**
 * Where one tree grows.
 *
 * @param at the first block of its trunk
 * @param type the server's name for the tree, or {@link #ICE}
 * @param seed rolls its shape
 */
public record TreeSpot(Spot at, String type, IsleBiome biome, long seed) {
  /** Not a tree: a spike of packed ice. */
  public static final String ICE = "ICE";

  private static final int HIGH = 32;
  private static final int LOW = 16;

  /** Above the height of a tree, so that no top of a bamboo is left in the air. */
  private static final int CANE = 8;

  /** Clear height it needs. */
  public int height() {
    return type.startsWith("MEGA") || type.equals("JUNGLE") ? HIGH : LOW;
  }

  /** The highest block to clear of bamboo and the like for it, which is inside the world. */
  public int top() {
    return Math.min(at.y() + height() + CANE, BlockChunk.HIGH - 1);
  }

  /** Large enough to hide a building behind it. */
  boolean big() {
    return height() == HIGH || type.contains("DARK") || type.contains("TALL");
  }

  /** Whether its trunk is two blocks wide. */
  public boolean wide() {
    return height() == HIGH || type.startsWith("DARK") || type.startsWith("PALE");
  }

  /** Distance other trees keep from it. */
  double room() {
    var wide = type.contains("DARK") || type.contains("PALE") || height() == HIGH;
    return wide ? 4.5 : 2.6;
  }

  /** Visits the blocks of an ice spike. */
  public void ice(BlockChunk.Visit visit) {
    if (!type.equals(ICE)) throw new IllegalStateException("Not an ice spike: " + type);
    var dice = new Lcg48(seed);
    var big = dice.nextInt(7) == 0;
    var height = big ? 22 + dice.nextInt(20) : 7 + dice.nextInt(13);
    var wide = big ? 1.8 : 2.7;
    for (var k = -3; k < height && at.y() + k < BlockChunk.HIGH; k++) {
      var q = wide * (1 - (double) Math.max(0, k) / height) + .2;
      var reach = (int) Math.ceil(q);
      for (var dx = -reach; dx <= reach; dx++) {
        for (var dz = -reach; dz <= reach; dz++) {
          if (Math.hypot(dx, dz) <= q) {
            visit.at(at.x() + dx, at.y() + k, at.z() + dz, Soil.PACKED_ICE);
          }
        }
      }
    }
  }
}
