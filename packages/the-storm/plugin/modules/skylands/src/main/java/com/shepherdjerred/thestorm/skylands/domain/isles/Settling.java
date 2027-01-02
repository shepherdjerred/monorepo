package com.shepherdjerred.thestorm.skylands.domain.isles;

/** What water, gravity and plants would do to a chunk, done before anybody sees it. */
final class Settling {
  private static final Block RED_SANDSTONE = Block.of("red_sandstone");

  private Settling() {}

  /** Closes any opening beside or below a lake. */
  static void dam(BlockChunk c) {
    for (var k = BlockChunk.LAYER; k < BlockChunk.CELLS; k++) {
      var b = c.cell(k);
      if (b != Rock.WATER && b != Rock.LAVA) continue;
      var x = k & 15;
      var z = k >> 4 & 15;
      if (x > 0) close(c, k - 1);
      if (x < 15) close(c, k + 1);
      if (z > 0) close(c, k - 16);
      if (z < 15) close(c, k + 16);
      close(c, k - BlockChunk.LAYER);
    }
  }

  private static void close(BlockChunk c, int cell) {
    if (c.cell(cell) == null) c.put(cell, Soil.STONE);
  }

  /**
   * Once the buildings are in: loose sand turns to stone, and cover left hanging over a hole goes.
   * Works upward, so a whole stalk goes.
   */
  static void settle(BlockChunk c) {
    for (var k = BlockChunk.LAYER; k < BlockChunk.CELLS; k++) {
      var b = c.cell(k);
      if (b == null) continue;
      var below = c.cell(k - BlockChunk.LAYER);
      if (below != null && below != Rock.WATER) continue;
      if (b.cover() || (below == null && b.plant())) c.put(k, null);
      else if (below == null) c.put(k, firm(b));
    }
  }

  private static Block firm(Block b) {
    if (b == Soil.SAND) return Soil.SANDSTONE;
    if (b == Soil.RED_SAND) return RED_SANDSTONE;
    return b == Soil.GRAVEL ? Rock.ANDESITE : b;
  }
}
