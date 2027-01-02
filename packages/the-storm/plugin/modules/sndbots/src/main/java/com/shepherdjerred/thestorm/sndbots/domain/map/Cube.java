package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;

/** Sixteen blocks each way, lined up with the world's own chunk sections. */
public record Cube(int x, int y, int z) {

  public static final int BITS = 4;
  public static final int SIZE = 1 << BITS;

  /** The cube {@code cell} is in. */
  public static Cube of(BlockPos cell) {
    return new Cube(cell.x() >> BITS, cell.y() >> BITS, cell.z() >> BITS);
  }

  /** Its lowest corner. */
  public BlockPos low() {
    return new BlockPos(x << BITS, y << BITS, z << BITS);
  }
}
