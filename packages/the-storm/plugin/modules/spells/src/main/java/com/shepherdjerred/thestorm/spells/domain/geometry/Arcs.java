package com.shepherdjerred.thestorm.spells.domain.geometry;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

/** Curved block layouts (Bulwark's rampart). Every method returns positions in a stable order. */
public final class Arcs {

  private Arcs() {}

  /**
   * A curved rampart {@code width} wide (odd) and {@code height} tall whose middle stands on {@code
   * base}, running across {@code facing} with both ends bending back toward the caster, who looks
   * along {@code facing}. The ends bend back by a third of the width, and each bend fills the step
   * beside it, so nothing slips through a corner.
   */
  public static List<BlockPos> rampart(BlockPos base, Facing facing, int width, int height) {
    if (width < 1 || width % 2 == 0) {
      throw new IllegalArgumentException("a rampart needs an odd, positive width: " + width);
    }
    if (height < 1) {
      throw new IllegalArgumentException("a rampart needs a positive height: " + height);
    }
    var half = width / 2;
    var depth = (width - 1) / 3;
    var across = facing.left();
    var footprint = new LinkedHashSet<BlockPos>();
    for (var along = -half; along <= half; along++) {
      var back = bend(along, half, depth);
      var inner = bend(along - Integer.signum(along), half, depth);
      for (var step = inner; step <= back; step++) {
        footprint.add(
            base.offset(
                across.dx() * along - facing.dx() * step,
                0,
                across.dz() * along - facing.dz() * step));
      }
    }
    var positions = new ArrayList<BlockPos>();
    for (var up = 0; up < height; up++) {
      for (var pos : footprint) {
        positions.add(pos.offset(0, up, 0));
      }
    }
    return positions;
  }

  /** How far the column {@code along} blocks from the middle bends back toward the caster. */
  static int bend(int along, int half, int depth) {
    if (half == 0) {
      return 0;
    }
    var ratio = (double) along / half;
    return (int) Math.round(depth * ratio * ratio);
  }
}
