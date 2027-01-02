package com.shepherdjerred.thestorm.sndbots.domain.live;

import java.util.Arrays;

/**
 * Blocks broken and placed along the ways being searched. Each way links its changes newest first,
 * sharing the older ones with the ways it grew from.
 */
final class Changes {
  static final int NONE = -1;

  /** A cell left empty by a block that fell: a change with no work in it. */
  static final byte FELL = 0;

  static final byte BROKEN = 1;
  static final byte PLACED = 2;

  private final Window window;
  private int count;
  private int[] cell = new int[256];
  private int[] code = new int[256];
  private byte[] kind = new byte[256];
  private int[] ticks = new int[256];
  private int[] older = new int[256];

  // What is laid in the window now, oldest first, and what was there before.
  private int laid;
  private int[] laidCell = new int[64];
  private int[] before = new int[64];
  private int[] chain = new int[64];

  Changes(Window window) {
    this.window = window;
  }

  void clear() {
    count = 0;
    laid = 0;
  }

  int count() {
    return count;
  }

  /** Forgets the changes added since there were {@code kept}. */
  void forget(int kept) {
    count = kept;
  }

  /** Adds a change to those of a way and lays it; returns the new newest. */
  int add(int previous, int at, int becomes) {
    if (count == cell.length) grow();
    cell[count] = at;
    code[count] = becomes;
    kind[count] = FELL;
    ticks[count] = 0;
    older[count] = previous;
    lay(at, becomes);
    return count++;
  }

  /** Says what work the change last added took. */
  void work(byte how, int took) {
    kind[count - 1] = how;
    ticks[count - 1] = took;
  }

  private void grow() {
    var size = count * 2;
    cell = Arrays.copyOf(cell, size);
    code = Arrays.copyOf(code, size);
    kind = Arrays.copyOf(kind, size);
    ticks = Arrays.copyOf(ticks, size);
    older = Arrays.copyOf(older, size);
  }

  private void lay(int at, int becomes) {
    if (laid == laidCell.length) {
      laidCell = Arrays.copyOf(laidCell, laid * 2);
      before = Arrays.copyOf(before, laid * 2);
    }
    laidCell[laid] = at;
    before[laid++] = window.lay(at, becomes);
  }

  /** Lays every change of a way in the window. */
  void layAll(int newest) {
    var length = 0;
    for (var change = newest; change != NONE; change = older[change]) {
      if (length == chain.length) chain = Arrays.copyOf(chain, length * 2);
      chain[length++] = change;
    }
    while (length > 0) {
      var change = chain[--length];
      lay(cell[change], code[change]);
    }
  }

  int laid() {
    return laid;
  }

  /** Lifts what was laid since there were {@code kept} changes in the window. */
  void liftTo(int kept) {
    while (laid > kept) {
      laid--;
      window.restore(laidCell[laid], before[laid]);
    }
  }

  int cell(int change) {
    return cell[change];
  }

  byte kind(int change) {
    return kind[change];
  }

  int ticks(int change) {
    return ticks[change];
  }

  int older(int change) {
    return older[change];
  }
}
