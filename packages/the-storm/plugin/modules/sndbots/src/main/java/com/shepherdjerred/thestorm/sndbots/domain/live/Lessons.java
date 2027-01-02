package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.Arrays;
import java.util.Optional;

/**
 * What a search that stopped short found out: that from some of the cells it looked at, the goal is
 * further than it seems. From behind a wall it is at least as far as the best place the search got
 * to, and from there on.
 */
public final class Lessons {
  public static final Lessons NONE = new Lessons(0, Optional.empty());

  private final long[] cells;
  private final float[] ticks;
  private final Optional<BlockPos> nearest;
  private int count;

  /** For at most {@code size} cells. */
  Lessons(int size, Optional<BlockPos> nearest) {
    this.nearest = nearest;
    cells = new long[size];
    ticks = new float[size];
  }

  void add(long cell, float toGo) {
    cells[count] = cell;
    ticks[count] = toGo;
    count++;
  }

  /** The place nearest the goal it found a way to, if nearer than where it began. */
  Optional<BlockPos> nearest() {
    return nearest;
  }

  public int count() {
    return count;
  }

  long cell(int index) {
    return cells[index];
  }

  float ticks(int index) {
    return ticks[index];
  }

  /** A cell in one number, never zero within the world's height. */
  static long key(int x, int y, int z) {
    return ((x & 0x3FF_FFFFL) << 38) | ((z & 0x3FF_FFFFL) << 12) | ((y + 1024) & 0xFFFL);
  }

  /** The cell of a {@link #key}. */
  static BlockPos cellOf(long key) {
    return new BlockPos((int) (key >> 38), (int) (key & 0xFFF) - 1024, (int) (key << 26 >> 38));
  }

  @Override
  public boolean equals(Object other) {
    return other instanceof Lessons lessons
        && count == lessons.count
        && nearest.equals(lessons.nearest)
        && Arrays.equals(cells, 0, count, lessons.cells, 0, count)
        && Arrays.equals(ticks, 0, count, lessons.ticks, 0, count);
  }

  @Override
  public int hashCode() {
    return count;
  }
}
