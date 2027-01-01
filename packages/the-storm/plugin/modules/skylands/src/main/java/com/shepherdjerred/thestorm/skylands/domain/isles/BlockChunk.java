package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.Arrays;
import org.jspecify.annotations.Nullable;

/**
 * One chunk of blocks while it is being made. Writes outside it are ignored, so a feature can be
 * drawn whole from any chunk it touches.
 */
public final class BlockChunk {
  public static final int LOW = -64;
  public static final int HIGH = 320;

  /** Cells in one layer, and so the step from a cell to the one above it. */
  static final int LAYER = 256;

  static final int CELLS = LAYER * (HIGH - LOW);

  private final int x0;
  private final int z0;
  private final @Nullable Block[] cells = new @Nullable Block[CELLS];

  BlockChunk(int cx, int cz) {
    x0 = cx * 16;
    z0 = cz * 16;
  }

  int x0() {
    return x0;
  }

  int z0() {
    return z0;
  }

  boolean has(int x, int y, int z) {
    return (x - x0 & ~15) == 0 && (z - z0 & ~15) == 0 && y >= LOW && y < HIGH;
  }

  private int index(int x, int y, int z) {
    return ((y - LOW) * 16 + z - z0) * 16 + x - x0;
  }

  /** Writes a block; null or air clears. */
  void set(int x, int y, int z, @Nullable Block block) {
    if (has(x, y, z)) put(index(x, y, z), block);
  }

  /** Writes only where nothing is yet. */
  void fill(int x, int y, int z, Block block) {
    if (open(x, y, z)) put(index(x, y, z), block);
  }

  /** The block, or null for air and for anywhere outside this chunk. */
  public @Nullable Block get(int x, int y, int z) {
    return has(x, y, z) ? cells[index(x, y, z)] : null;
  }

  boolean open(int x, int y, int z) {
    return has(x, y, z) && cells[index(x, y, z)] == null;
  }

  @Nullable Block cell(int index) {
    return cells[index];
  }

  void put(int index, @Nullable Block block) {
    cells[index] = block == Block.AIR ? null : block;
  }

  /** Where each block goes. */
  @FunctionalInterface
  public interface Visit {
    void at(int x, int y, int z, Block block);
  }

  /** Visits every block from the bottom up, with world coordinates. */
  public void each(Visit visit) {
    for (var k = 0; k < CELLS; k++) {
      var block = cells[k];
      if (block != null) visit.at(x0 + (k & 15), LOW + (k >> 8), z0 + (k >> 4 & 15), block);
    }
  }

  @Override
  public boolean equals(@Nullable Object other) {
    return other instanceof BlockChunk o
        && x0 == o.x0
        && z0 == o.z0
        && Arrays.equals(cells, o.cells);
  }

  @Override
  public int hashCode() {
    return 31 * (31 * x0 + z0) + Arrays.hashCode(cells);
  }
}
