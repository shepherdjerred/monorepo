package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.GridBounds;
import com.shepherdjerred.thestorm.sndbots.domain.map.StairQuarters;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import java.util.random.RandomGenerator;

/**
 * A made-up town on rolling ground: streets between two-storey houses with doors, windows and
 * stairs, a river with one bridge, trees and garden fences. Blasts can then be dug out of it.
 */
final class SyntheticTown {
  static final int SIZE = 160;
  private static final int HEIGHT = 48;
  private static final int PLOT = 16;
  private static final int RIVER = 72;

  final TestBlocks blocks =
      new TestBlocks(new GridBounds(new BlockPos(0, 0, 0), SIZE, HEIGHT, SIZE));
  private final RandomGenerator random;

  SyntheticTown(RandomGenerator random) {
    this.random = random;
    for (var x = 0; x < SIZE; x++)
      for (var z = 0; z < SIZE; z++) column(new BlockPos(x, 0, z), ground(x, z), BlockShape.FULL);
    river();
    for (var x = 0; x + PLOT <= SIZE; x += PLOT)
      for (var z = 0; z + PLOT <= SIZE; z += PLOT) if (x + PLOT <= RIVER || x > RIVER) plot(x, z);
  }

  /** The height of the open ground, whose top block is one lower. */
  static int ground(int x, int z) {
    return 16 + (int) Math.round(3 * StrictMath.sin(x / 19.0) + 3 * StrictMath.cos(z / 23.0));
  }

  private void column(BlockPos foot, int top, BlockShape shape) {
    for (var y = foot.y(); y < top; y++) blocks.set(new BlockPos(foot.x(), y, foot.z()), shape);
  }

  private void river() {
    for (var z = 0; z < SIZE; z++)
      for (var x = RIVER; x < RIVER + 6; x++) {
        var bed = ground(x, z) - 4;
        column(new BlockPos(x, bed, z), HEIGHT, BlockShape.PASSABLE);
        column(new BlockPos(x, bed, z), bed + 3, BlockShape.LIQUID);
        if (z >= 78 && z < 81) blocks.set(new BlockPos(x, ground(x, z) - 1, z), BlockShape.FULL);
      }
  }

  private void plot(int x, int z) {
    var floor = ground(x + PLOT / 2, z + PLOT / 2);
    if (random.nextInt(5) == 0) garden(x, z);
    else house(new BlockPos(x + 4, floor, z + 4), 8 + random.nextInt(2));
  }

  private void garden(int x, int z) {
    for (var i = 2; i < 14; i++) {
      if (i == 8) continue;
      blocks.set(new BlockPos(x + i, ground(x + i, z + 2), z + 2), BlockShape.FENCE);
      blocks.set(new BlockPos(x + 2, ground(x + 2, z + i), z + i), BlockShape.FENCE);
    }
    var top = ground(x + 9, z + 9);
    column(new BlockPos(x + 9, top, z + 9), top + 5, BlockShape.FULL);
    blocks.fill(
        new BlockPos(x + 7, top + 4, z + 7),
        new BlockPos(x + 11, top + 6, z + 11),
        BlockShape.FULL);
  }

  private void house(BlockPos low, int width) {
    var end = width - 1;
    for (var dx = 0; dx < width; dx++)
      for (var dz = 0; dz < width; dz++) {
        var wall = dx == 0 || dz == 0 || dx == end || dz == end;
        column(new BlockPos(low.x() + dx, low.y() - 5, low.z() + dz), low.y(), BlockShape.FULL);
        column(
            new BlockPos(low.x() + dx, low.y(), low.z() + dz),
            low.y() + 9,
            wall ? BlockShape.FULL : BlockShape.PASSABLE);
        if (!wall) blocks.set(low.offset(dx, 4, dz), BlockShape.FULL);
        blocks.set(low.offset(dx, 9, dz), BlockShape.SLAB_BOTTOM);
      }
    for (var side = 2; side < end; side += 2) {
      blocks.set(low.offset(side, 2, end), BlockShape.PANE);
      blocks.set(low.offset(end, 6, side), BlockShape.PANE);
    }
    var door = low.offset(width / 2, 0, 0);
    blocks.set(door, BlockShape.DOOR).set(door.up(), BlockShape.DOOR);
    for (var out = 1; out < 4; out++) doorstep(door.offset(0, 0, -out));
    for (var step = 0; step < 4; step++) {
      blocks.stair(low.offset(1, step, 2 + step), StairQuarters.Facing.SOUTH);
      blocks.set(low.offset(1, 4, 2 + step), BlockShape.PASSABLE);
    }
    blocks.set(low.offset(1, 4, 5), BlockShape.FULL);
  }

  /** Level ground before a door, whatever the slope. */
  private void doorstep(BlockPos cell) {
    column(new BlockPos(cell.x(), cell.y() - 5, cell.z()), cell.y(), BlockShape.FULL);
    column(new BlockPos(cell.x(), cell.y(), cell.z()), cell.y() + 3, BlockShape.PASSABLE);
  }

  /** Bowls three to seven blocks deep, running into each other, between two corners. */
  void blast(BlockPos low, BlockPos high, int count) {
    for (var i = 0; i < count; i++) {
      var x = low.x() + random.nextInt(high.x() - low.x());
      var z = low.z() + random.nextInt(high.z() - low.z());
      var depth = 3 + random.nextInt(5);
      bowl(new BlockPos(x, ground(x, z) + 1, z), depth);
    }
  }

  private void bowl(BlockPos centre, int radius) {
    for (var dx = -radius; dx <= radius; dx++)
      for (var dy = -radius; dy <= radius; dy++)
        for (var dz = -radius; dz <= radius; dz++) {
          var cell = centre.offset(dx, dy, dz);
          // Ragged, as blasts are.
          var reach = radius - random.nextDouble();
          if (dx * dx + dy * dy + dz * dz <= reach * reach && blocks.bounds().contains(cell))
            blocks.set(cell, BlockShape.PASSABLE);
        }
  }

  /** Whether a place is on a roof or a treetop, where no way need lead. */
  boolean aloft(BlockPos cell) {
    return cell.y() > ground(cell.x(), cell.z()) + 1;
  }

  /** Somewhere to stand in the open near a column. */
  BlockPos street(int x, int z) {
    for (var y = HEIGHT - 3; y > 0; y--)
      if (blocks.shape(new BlockPos(x, y - 1, z)).standable()) return new BlockPos(x, y, z);
    throw new IllegalStateException("no ground at " + x + ", " + z);
  }
}
