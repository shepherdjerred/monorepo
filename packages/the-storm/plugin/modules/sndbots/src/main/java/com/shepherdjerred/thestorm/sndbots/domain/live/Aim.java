package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockClassification;
import com.shepherdjerred.thestorm.sndbots.domain.map.CellCode;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footing;
import java.util.Optional;

/**
 * What a search is to reach of an errand.
 *
 * @param goal where to
 * @param cell the middle of it
 * @param last whether that is the errand's end
 */
record Aim(Goal goal, BlockPos cell, boolean last) {

  /** How far ahead a search looks, in a straight line and along the planned way. */
  private static final double HORIZON = 28;

  private static final double WINDING = 42;

  /** The next stretch is at least this long. */
  private static final double STRETCH = 3;

  /** How far from where it was to stand a body may end up when the ground there has gone. */
  private static final int LEEWAY = 4;

  /**
   * The furthest point of the planned way that is near enough and can still be stood on; the end
   * itself when it is near, when nothing before it will do, or when there is no planned way.
   */
  static Aim at(Errand errand, Vec3 feet, BlockClassification blocks) {
    return stretch(errand, feet, footing(blocks))
        .map(cell -> new Aim(Goal.at(cell), cell, false))
        .orElseGet(() -> end(errand, blocks));
  }

  /** The errand's end, or as near it as a body can stand. */
  static Aim end(Errand errand, BlockClassification blocks) {
    var cell = Starts.base(errand.end());
    return new Aim(end(cell, footing(blocks)), cell, true);
  }

  /** A cell to go to and stay in. */
  static Aim cell(BlockPos cell) {
    return new Aim(Goal.at(cell), cell, true);
  }

  /** Whether a body can still stand in the middle of it. */
  boolean stands(BlockClassification blocks) {
    return node(footing(blocks), cell);
  }

  private static Footing footing(BlockClassification blocks) {
    return new Footing((x, y, z) -> CellCode.of(blocks, x, y, z));
  }

  private static Optional<BlockPos> stretch(Errand errand, Vec3 feet, Footing footing) {
    var walked = 0.0;
    var from = feet;
    Optional<BlockPos> furthest = Optional.empty();
    for (var point : errand.planned()) {
      walked += from.distance(point.pos());
      from = point.pos();
      if (walked > WINDING) return furthest;
      var away = from.distance(feet);
      var cell = Starts.base(from);
      if (away >= STRETCH && away <= HORIZON && node(footing, cell)) furthest = Optional.of(cell);
    }
    return Optional.empty();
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
