package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;

/**
 * One block to break or place before a step. Falling blocks are broken in the cell they drop into,
 * so a cell under sand is broken more than once.
 */
public record Labour(Kind kind, BlockPos cell, int ticks) {
  public enum Kind {
    BREAK,
    PLACE
  }
}
