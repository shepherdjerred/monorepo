package com.shepherdjerred.thestorm.sndbots.app.battle;

/** One chunk of a battlefield, by chunk coordinates. */
public record Cell(int x, int z) {

  private static final int CHUNK_BITS = 4;

  /** The chunk containing the block column at {@code blockX}, {@code blockZ}. */
  public static Cell at(int blockX, int blockZ) {
    return new Cell(blockX >> CHUNK_BITS, blockZ >> CHUNK_BITS);
  }
}
