package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import java.util.Arrays;

/**
 * Every way found to some position, in the order found. A better way to the same position is a new
 * record, and the old one stays, so what was built on it still has the ground it stood on. So does
 * a slower one that has more of an allowance left: it may be the only one to get any further.
 */
final class Records {
  static final int NONE = -1;

  int count;
  int[] cell = new int[8192];
  int[] parent = new int[8192];

  /** Tolled ticks so far, and at least how many to go. */
  float[] gone = new float[8192];

  float[] toGo = new float[8192];

  /** Of the last step alone. Null for where the body already is. */
  @org.jspecify.annotations.Nullable Hop[] hop = new Hop[8192];

  float[] ticks = new float[8192];

  /** The movement rules' own ticks for the last step: what its flight takes, if it is a leap. */
  float[] flight = new float[8192];

  /** The newest of the changes to the blocks on the way here, in {@link Changes}. */
  int[] changes = new int[8192];

  int[] placed = new int[8192];
  int[] damage = new int[8192];
  boolean[] closed = new boolean[8192];

  /** Whether a step from here leads out of the window. */
  boolean[] leaves = new boolean[8192];

  /** The record of the same cell before this one, or {@link #NONE}. */
  private int[] before = new int[8192];

  // The newest record of each cell. Never cleared: one that is not of this cell is from before.
  private final int[] newest = new int[Window.VOLUME];

  void clear() {
    count = 0;
  }

  private int newest(int at) {
    var record = newest[at];
    return record < count && cell[record] == at ? record : NONE;
  }

  /** Whether a way to a cell is no better in anything than one already known. */
  boolean beaten(int at, float reached, int harm, int blocks) {
    for (var known = newest(at); known != NONE; known = before[known])
      if (gone[known] <= reached && damage[known] <= harm && placed[known] <= blocks) return true;
    return false;
  }

  /** Whether no later way to the same cell is as good in everything. */
  boolean stands(int record) {
    for (var later = newest(cell[record]); later != record; later = before[later])
      if (gone[later] <= gone[record]
          && damage[later] <= damage[record]
          && placed[later] <= placed[record]) return false;
    return true;
  }

  /** Whether it is the slowest of the ways to its cell that stand. */
  boolean slowest(int record) {
    for (var other = newest(cell[record]); other != NONE; other = before[other])
      if (gone[other] > gone[record] && stands(other)) return false;
    return stands(record);
  }

  /** A new way to a cell, not {@link #beaten}. The caller fills in the rest of it. */
  int add(int at, int from) {
    if (count == cell.length) grow();
    var known = newest(at);
    var record = count++;
    before[record] = known;
    cell[record] = at;
    parent[record] = from;
    closed[record] = false;
    leaves[record] = false;
    newest[at] = record;
    return record;
  }

  private void grow() {
    var size = count * 2;
    cell = Arrays.copyOf(cell, size);
    parent = Arrays.copyOf(parent, size);
    before = Arrays.copyOf(before, size);
    gone = Arrays.copyOf(gone, size);
    toGo = Arrays.copyOf(toGo, size);
    hop = Arrays.copyOf(hop, size);
    ticks = Arrays.copyOf(ticks, size);
    flight = Arrays.copyOf(flight, size);
    changes = Arrays.copyOf(changes, size);
    placed = Arrays.copyOf(placed, size);
    damage = Arrays.copyOf(damage, size);
    closed = Arrays.copyOf(closed, size);
    leaves = Arrays.copyOf(leaves, size);
  }
}
