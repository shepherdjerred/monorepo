package com.shepherdjerred.thestorm.sndbots.domain.live;

/** What a body can dig and build: its tools, the blocks it carries and where it may use them. */
public interface BlockWork {

  /** A block no tool the body carries gets through. */
  int UNBREAKABLE = -1;

  /** Ticks to break the block in a cell with the best tool carried, or {@link #UNBREAKABLE}. */
  int breakTicks(int x, int y, int z);

  /** Whether the block in a cell drops when what is under it goes, as sand does. */
  boolean falls(int x, int y, int z);

  /** How many blocks are left to place. */
  int blocks();

  /** Ticks to place one block. */
  default int placeTicks() {
    return 20;
  }

  /** Whether the caller lets the body break the block in a cell: not one a friend stands on. */
  default boolean mayBreak(int x, int y, int z) {
    return true;
  }

  /** Whether the caller lets the body put a block in a cell: not one that shuts a friend's way. */
  default boolean mayPlace(int x, int y, int z) {
    return true;
  }
}
