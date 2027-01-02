package com.shepherdjerred.thestorm.sndbots.domain.live;

import java.util.Arrays;

/**
 * Positions waiting to be looked at, the one with the shortest way through it first and, among
 * equals, the one furthest along. Equal pushes in an equal order always come out in the same one.
 */
final class OpenHeap {
  private long[] keys = new long[4096];
  private int[] records = new int[4096];
  private int size;

  void clear() {
    size = 0;
  }

  boolean isEmpty() {
    return size == 0;
  }

  /**
   * @param total ticks of the whole way through the position, not negative
   * @param gone how many of them lead to it, not negative
   */
  void push(float total, float gone, int record) {
    if (size == keys.length) {
      keys = Arrays.copyOf(keys, size * 2);
      records = Arrays.copyOf(records, size * 2);
    }
    // The bits of floats that are not negative sort as the floats do.
    var key =
        ((long) Float.floatToIntBits(total) << 32)
            | (Integer.MAX_VALUE - Float.floatToIntBits(gone));
    var at = size++;
    while (at > 0 && keys[(at - 1) >> 2] > key) {
      var above = (at - 1) >> 2;
      keys[at] = keys[above];
      records[at] = records[above];
      at = above;
    }
    keys[at] = key;
    records[at] = record;
  }

  int pop() {
    var first = records[0];
    size--;
    if (size > 0) sink(keys[size], records[size]);
    return first;
  }

  private void sink(long key, int record) {
    var at = 0;
    for (var below = least(0); below >= 0 && keys[below] < key; below = least(at)) {
      keys[at] = keys[below];
      records[at] = records[below];
      at = below;
    }
    keys[at] = key;
    records[at] = record;
  }

  /** The smallest of the four below, or -1 if there are none. */
  private int least(int at) {
    var child = at * 4 + 1;
    if (child >= size) return -1;
    var least = child;
    for (var other = child + 1; other < Math.min(child + 4, size); other++)
      if (keys[other] < keys[least]) least = other;
    return least;
  }
}
