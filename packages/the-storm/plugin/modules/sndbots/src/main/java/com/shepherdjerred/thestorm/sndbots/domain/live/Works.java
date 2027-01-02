package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellCode;
import com.shepherdjerred.thestorm.sndbots.domain.map.Moves;

/**
 * The ways a body can dig or build itself a step: break or place the blocks that stop it, and then
 * ask the ordinary movement rules what step that opens. What it changes stays laid in the window
 * until lifted.
 */
final class Works {

  /** Level, over a gap, up and down in each of four directions; straight down; straight up. */
  static final int KINDS = 18;

  private static final int SHAFT = 16;
  private static final int[] DX = {1, -1, 0, 0};
  private static final int[] DZ = {0, 0, 1, -1};
  private static final int EMPTY = CellCode.of(BlockShape.PASSABLE);
  private static final int FILLED = CellCode.of(BlockShape.FULL);

  /** More loose blocks than this over a cell and it is left alone. */
  private static final int MOST_LOOSE = 8;

  private final Workspace space;
  private int x;
  private int y;
  private int z;
  private int older;
  private int left;
  private int newest;
  private int ticks;
  private int placed;

  Works(Workspace space) {
    this.space = space;
  }

  /** Stands the body in a cell. */
  Works at(int fromX, int fromY, int fromZ) {
    x = fromX;
    y = fromY;
    z = fromZ;
    return this;
  }

  /** Starts on a step after the changes up to {@code changes}, with {@code blocks} to place. */
  void after(int changes, int blocks) {
    older = changes;
    left = blocks;
    newest = older;
    ticks = 0;
    placed = 0;
  }

  int newest() {
    return newest;
  }

  /** Ticks of the work so far. */
  int ticks() {
    return ticks;
  }

  int placed() {
    return placed;
  }

  /** Does one kind of work, if it is called for and can be done. */
  boolean attempt(int kind, BlockWork work) {
    after(older, left);
    if (kind == SHAFT) return blocked(x, y - 1, z) && dig(work, x, y - 1, z);
    if (kind > SHAFT) return pillar(work);
    var aheadX = x + DX[kind & 3];
    var aheadZ = z + DZ[kind & 3];
    return switch (kind >> 2) {
      case 0 -> through(work, aheadX, aheadZ) && newest != older;
      case 1 -> bridge(work, aheadX, aheadZ);
      case 2 -> up(work, aheadX, aheadZ);
      default ->
          blocked(aheadX, y - 1, aheadZ)
              && through(work, aheadX, aheadZ)
              && dig(work, aheadX, y - 1, aheadZ);
    };
  }

  /** The step the last work opened, if it opened one. */
  Moves opened(int kind) {
    var rules = space.rules.at(x, y, z);
    if (kind == SHAFT) return rules.down();
    return kind > SHAFT ? rules.hoist() : rules.across(DX[kind & 3], DZ[kind & 3]);
  }

  private boolean through(BlockWork work, int aheadX, int aheadZ) {
    return dig(work, aheadX, y + 1, aheadZ) && dig(work, aheadX, y, aheadZ);
  }

  private boolean bridge(BlockWork work, int aheadX, int aheadZ) {
    return space.footing.passable(aheadX, y - 1, aheadZ)
        && through(work, aheadX, aheadZ)
        && place(work, aheadX, y - 1, aheadZ);
  }

  private boolean up(BlockWork work, int aheadX, int aheadZ) {
    return space.footing.standable(aheadX, y, aheadZ)
        && dig(work, x, y + 2, z)
        && dig(work, aheadX, y + 2, aheadZ)
        && dig(work, aheadX, y + 1, aheadZ)
        && newest != older;
  }

  /** Jumps and puts a block where it stood. From a slab that is higher than a jump. */
  private boolean pillar(BlockWork work) {
    return space.footing.standable(x, y - 1, z)
        && space.footing.halfOffset(x, y, z) == 0
        && dig(work, x, y + 2, z)
        && place(work, x, y, z);
  }

  /** Whether there is something in a cell to break. */
  boolean blocked(int atX, int atY, int atZ) {
    return !space.footing.passable(atX, atY, atZ);
  }

  /**
   * Breaks the block in a cell and every loose one that then drops into it. True at once if there
   * is none. Loose blocks over the body's own head would bury it, so those are left alone.
   */
  boolean dig(BlockWork work, int atX, int atY, int atZ) {
    if (!blocked(atX, atY, atZ)) return true;
    if (!breakable(work, atX, atY, atZ)) return false;
    var cell = space.window.index(atX, atY, atZ);
    change(cell, EMPTY);
    spend(Changes.BROKEN, work.breakTicks(atX, atY, atZ));
    var overhead = atX == x && atZ == z && atY > y;
    for (var loose = atY + 1; loose(work, atX, loose, atZ); loose++) {
      if (overhead || loose - atY > MOST_LOOSE || !breakable(work, atX, loose, atZ)) return false;
      change(space.window.index(atX, loose, atZ), EMPTY);
      change(cell, EMPTY);
      spend(Changes.BROKEN, work.breakTicks(atX, loose, atZ));
    }
    return true;
  }

  private boolean loose(BlockWork work, int atX, int atY, int atZ) {
    return blocked(atX, atY, atZ)
        && space.footing.at(atX, atY, atZ) != CellCode.OUTSIDE
        && !laid(atX, atY, atZ)
        && work.falls(atX, atY, atZ);
  }

  private boolean laid(int atX, int atY, int atZ) {
    var index = space.window.index(atX, atY, atZ);
    return index >= 0 && space.window.laid(index);
  }

  private boolean breakable(BlockWork work, int atX, int atY, int atZ) {
    var code = space.footing.at(atX, atY, atZ);
    return code != CellCode.OUTSIDE
        && !CellCode.is(code, BlockShape.HAZARD)
        && space.window.index(atX, atY, atZ) >= 0
        && !laid(atX, atY, atZ)
        && !CellCode.waterlogged(code)
        && dry(atX, atY, atZ)
        && work.mayBreak(atX, atY, atZ)
        && work.breakTicks(atX, atY, atZ) >= 0;
  }

  /** Whether nothing would flow into the cell: water and lava run sideways and down. */
  private boolean dry(int atX, int atY, int atZ) {
    if (flows(atX, atY + 1, atZ)) return false;
    for (var side = 0; side < DX.length; side++)
      if (flows(atX + DX[side], atY, atZ + DZ[side])) return false;
    return true;
  }

  private boolean flows(int atX, int atY, int atZ) {
    var code = space.footing.at(atX, atY, atZ);
    // Lava and fire share a shape, so the block beside a fire is left alone too.
    return CellCode.swims(code)
        || CellCode.waterlogged(code)
        || CellCode.is(code, BlockShape.HAZARD);
  }

  /** Puts a block in an open or flooded cell that touches another. */
  boolean place(BlockWork work, int atX, int atY, int atZ) {
    var code = space.footing.at(atX, atY, atZ);
    var index = space.window.index(atX, atY, atZ);
    if (index < 0
        || placed >= left
        || !(code == EMPTY || CellCode.swims(code))
        || !touches(atX, atY, atZ)
        || !work.mayPlace(atX, atY, atZ)) return false;
    change(index, FILLED);
    spend(Changes.PLACED, work.placeTicks());
    placed++;
    return true;
  }

  private boolean touches(int atX, int atY, int atZ) {
    var footing = space.footing;
    if (footing.standable(atX, atY - 1, atZ) || footing.standable(atX, atY + 1, atZ)) return true;
    for (var side = 0; side < DX.length; side++)
      if (footing.standable(atX + DX[side], atY, atZ + DZ[side])) return true;
    return false;
  }

  private void change(int index, int becomes) {
    newest = space.changes.add(newest, index, becomes);
  }

  private void spend(byte how, int took) {
    space.changes.work(how, took);
    ticks += took;
  }
}
