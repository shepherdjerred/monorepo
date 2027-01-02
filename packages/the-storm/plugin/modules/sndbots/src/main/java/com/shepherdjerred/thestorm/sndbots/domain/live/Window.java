package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockClassification;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellCode;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footing;
import java.util.Arrays;

/**
 * The blocks around a search, each read from the world once and then kept in a flat array, where a
 * search may also lay and lift blocks of its own. Cells beyond it are read from the world anew.
 */
final class Window implements Footing.Cells {
  private static final int SIDE_BITS = 7;
  private static final int HEIGHT_BITS = 6;
  private static final int SIDE = 1 << SIDE_BITS;
  private static final int HEIGHT = 1 << HEIGHT_BITS;
  static final int VOLUME = SIDE * SIDE * HEIGHT;

  private static final int CODE = (1 << CellCode.BITS) - 1;
  private static final int TRAIL = 1 << CellCode.BITS;
  private static final int LAID = TRAIL << 1;
  private static final int STAMP = 17;
  private static final int LAST_STAMP = (1 << 15) - 1;

  // The stamp of the search that read a cell, over its code and this class's marks.
  private final int[] cells = new int[VOLUME];
  private BlockClassification blocks;
  private int stamp;
  private int lowX;
  private int lowY;
  private int lowZ;

  Window(BlockClassification blocks) {
    this.blocks = blocks;
  }

  /** Forgets everything and looks at {@code around} instead. */
  void open(BlockClassification world, BlockPos around) {
    blocks = world;
    lowX = around.x() - SIDE / 2;
    lowY = around.y() - HEIGHT / 2;
    lowZ = around.z() - SIDE / 2;
    if (stamp == LAST_STAMP) {
      Arrays.fill(cells, 0);
      stamp = 0;
    }
    stamp++;
  }

  /** Where a cell is kept, or -1 beyond the window. */
  int index(int x, int y, int z) {
    var dx = x - lowX;
    var dy = y - lowY;
    var dz = z - lowZ;
    if (((dx | dz) >>> SIDE_BITS) != 0 || (dy >>> HEIGHT_BITS) != 0) return -1;
    return (((dx << SIDE_BITS) | dz) << HEIGHT_BITS) | dy;
  }

  int x(int index) {
    return lowX + (index >>> (SIDE_BITS + HEIGHT_BITS));
  }

  int y(int index) {
    return lowY + (index & (HEIGHT - 1));
  }

  int z(int index) {
    return lowZ + ((index >>> HEIGHT_BITS) & (SIDE - 1));
  }

  BlockPos cell(int index) {
    return new BlockPos(x(index), y(index), z(index));
  }

  @Override
  public int at(int x, int y, int z) {
    var index = index(x, y, z);
    return index < 0 ? CellCode.of(blocks, x, y, z) : load(index) & CODE;
  }

  private int load(int index) {
    var kept = cells[index];
    if ((kept >>> STAMP) == stamp) return kept;
    var read = (stamp << STAMP) | CellCode.of(blocks, x(index), y(index), z(index));
    cells[index] = read;
    return read;
  }

  /** Lays {@code code} in a cell and returns what to {@link #restore} there afterwards. */
  int lay(int index, int code) {
    var before = load(index);
    cells[index] = (before & ~CODE) | code | LAID;
    return before;
  }

  void restore(int index, int before) {
    cells[index] = before;
  }

  /** Whether the search itself changed the cell, so that the world cannot be asked about it. */
  boolean laid(int index) {
    return (load(index) & LAID) != 0;
  }

  void markTrail(int x, int y, int z) {
    var index = index(x, y, z);
    if (index >= 0) cells[index] = load(index) | TRAIL;
  }

  boolean onTrail(int x, int y, int z) {
    var index = index(x, y, z);
    return index >= 0 && (load(index) & TRAIL) != 0;
  }
}
