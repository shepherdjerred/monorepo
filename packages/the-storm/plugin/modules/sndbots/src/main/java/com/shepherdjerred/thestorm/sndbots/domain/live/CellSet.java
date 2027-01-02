package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.Arrays;
import java.util.Collection;

/** Single cells, packed so that asking about one allocates nothing. */
final class CellSet implements Goal.Place {
  private final long[] cells;

  private CellSet(Collection<BlockPos> cells) {
    this.cells =
        cells.stream().mapToLong(cell -> pack(cell.x(), cell.y(), cell.z())).sorted().toArray();
  }

  static Goal of(Collection<BlockPos> cells) {
    var around = Stretch.of(cells);
    return Goal.in(around.low(), around.high(), new CellSet(cells));
  }

  private static long pack(int x, int y, int z) {
    return (((long) x & 0x3FF_FFFF) << 38) | (((long) z & 0x3FF_FFFF) << 12) | (y & 0xFFF);
  }

  @Override
  public boolean contains(int x, int y, int z) {
    return Arrays.binarySearch(cells, pack(x, y, z)) >= 0;
  }
}
