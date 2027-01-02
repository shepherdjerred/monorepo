package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.AABB;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.StairQuarters;
import java.util.ArrayList;
import java.util.List;

/** The collision boxes of each kind of block, within its own cell. */
final class BlockBoxes {

  private static final double HALF = 0.5;

  /** A fence is taller than its cell, so that nobody jumps it. */
  private static final double FENCE = 1.5;

  private static final int KINDS = BlockShape.values().length;
  private static final List<List<AABB>> BOXES = all();

  private BlockBoxes() {}

  static List<AABB> of(BlockGrid.Block block) {
    return BOXES.get(block.shape().code() * (StairQuarters.ALL + 1) + block.halfSteps());
  }

  private static List<List<AABB>> all() {
    var boxes = new ArrayList<List<AABB>>();
    for (var code = 0; code < KINDS; code++) {
      var shape = BlockShape.ofCode((byte) code);
      for (var half = 0; half <= StairQuarters.ALL; half++) boxes.add(boxes(shape, half));
    }
    return List.copyOf(boxes);
  }

  private static List<AABB> boxes(BlockShape shape, int halfSteps) {
    return switch (shape) {
      // A pane is thinner than this, but no body fits through the gap beside one either.
      case FULL, PANE, SOLID_HAZARD -> List.of(layer(0, 1));
      case SLAB_BOTTOM -> List.of(layer(0, HALF));
      case SLAB_TOP -> List.of(layer(HALF, 1));
      case FENCE -> List.of(layer(0, FENCE));
      case STAIRS -> stairs(halfSteps);
      case LIQUID, LADDER, PASSABLE, HAZARD, DOOR -> List.of();
    };
  }

  private static List<AABB> stairs(int halfSteps) {
    var boxes = new ArrayList<AABB>();
    boxes.add(layer(0, HALF));
    for (var quarter = 0; quarter < 4; quarter++) {
      if ((halfSteps & (1 << quarter)) != 0) continue;
      var x = (quarter & 1) * HALF;
      var z = (quarter >> 1) * HALF;
      boxes.add(new AABB(new Vec3(x, HALF, z), new Vec3(x + HALF, 1, z + HALF)));
    }
    return List.copyOf(boxes);
  }

  private static AABB layer(double low, double high) {
    return new AABB(new Vec3(0, low, 0), new Vec3(1, high, 1));
  }
}
