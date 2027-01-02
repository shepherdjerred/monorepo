package com.shepherdjerred.thestorm.war.domain;

import java.util.List;

/** One chunk of a battlefield, by chunk coordinates. */
public record Tile(int x, int z) {

  private static final int CHUNK_BITS = 4;
  private static final int CHUNK = 16;

  public static Tile at(int blockX, int blockZ) {
    return new Tile(blockX >> CHUNK_BITS, blockZ >> CHUNK_BITS);
  }

  /** The four chunks sharing an edge with this one. */
  public List<Tile> neighbours() {
    return List.of(new Tile(x + 1, z), new Tile(x - 1, z), new Tile(x, z + 1), new Tile(x, z - 1));
  }

  /** How far {@code other} is from this one, in chunks as the crow flies. */
  double away(Tile other) {
    return Math.hypot(x - other.x, z - other.z);
  }

  public int minBlockX() {
    return x * CHUNK;
  }

  public int minBlockZ() {
    return z * CHUNK;
  }
}
