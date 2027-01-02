package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockClassification;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellCode;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footing;

/**
 * What a search is to reach of an errand.
 *
 * @param goal where to
 * @param cell the middle of it
 */
record Aim(Goal goal, BlockPos cell) {

  /** How far from where it was to stand a body may end up when the ground there has gone. */
  private static final int LEEWAY = 4;

  /** The errand's end, or as near it as a body can stand. */
  static Aim end(Errand errand, BlockClassification blocks) {
    var cell = Starts.base(errand.end());
    return new Aim(end(cell, footing(blocks)), cell);
  }

  /** A cell to go to and stay in. */
  static Aim cell(BlockPos cell) {
    return new Aim(Goal.at(cell), cell);
  }

  /** Whether a body can still stand in the middle of it. */
  boolean stands(BlockClassification blocks) {
    return node(footing(blocks), cell);
  }

  private static Footing footing(BlockClassification blocks) {
    return new Footing((x, y, z) -> CellCode.of(blocks, x, y, z));
  }

  private static Goal end(BlockPos cell, Footing footing) {
    for (var reach = 0; reach < LEEWAY; reach++) {
      if (standsWithin(footing, cell, reach)) return Goal.within(cell, reach);
    }
    return Goal.within(cell, LEEWAY);
  }

  private static boolean standsWithin(Footing footing, BlockPos middle, int reach) {
    for (var dx = -reach; dx <= reach; dx++)
      for (var dz = -reach; dz <= reach; dz++)
        for (var dy = -reach; dy <= reach; dy++)
          if (node(footing, middle.offset(dx, dy, dz))) return true;
    return false;
  }

  private static boolean node(Footing footing, BlockPos cell) {
    return footing.node(cell.x(), cell.y(), cell.z());
  }
}
