package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.Arrays;

/** Blocks a test lays one at a time; empty space until then. */
public final class TestBlocks implements BlockClassification {
  private final GridBounds bounds;
  private final BlockShape[] shapes;
  private final int[] halfSteps;
  private final boolean[] slow;
  private final boolean[] soaked;

  public TestBlocks(GridBounds bounds) {
    this.bounds = bounds;
    shapes = new BlockShape[bounds.volume()];
    Arrays.fill(shapes, BlockShape.PASSABLE);
    halfSteps = new int[bounds.volume()];
    slow = new boolean[bounds.volume()];
    soaked = new boolean[bounds.volume()];
  }

  /** Empty space from the origin up. */
  public static TestBlocks empty(int sizeX, int sizeY, int sizeZ) {
    return new TestBlocks(new GridBounds(new BlockPos(0, 0, 0), sizeX, sizeY, sizeZ));
  }

  /** Solid ground below {@code height}, open above. */
  public static TestBlocks ground(int size, int sizeY, int height) {
    return empty(size, sizeY, size)
        .fill(new BlockPos(0, 0, 0), new BlockPos(size - 1, height - 1, size - 1), BlockShape.FULL);
  }

  public TestBlocks set(BlockPos cell, BlockShape shape) {
    var index = bounds.index(cell);
    shapes[index] = shape;
    halfSteps[index] = 0;
    slow[index] = false;
    soaked[index] = false;
    return this;
  }

  /** Both corners included. */
  public TestBlocks fill(BlockPos low, BlockPos high, BlockShape shape) {
    for (var y = low.y(); y <= high.y(); y++)
      for (var z = low.z(); z <= high.z(); z++)
        for (var x = low.x(); x <= high.x(); x++) set(new BlockPos(x, y, z), shape);
    return this;
  }

  public TestBlocks stair(BlockPos cell, StairQuarters.Facing facing) {
    set(cell, BlockShape.STAIRS);
    halfSteps[bounds.index(cell)] = StairQuarters.halfStep(facing, StairQuarters.Shape.STRAIGHT);
    return this;
  }

  public TestBlocks cobweb(BlockPos cell) {
    set(cell, BlockShape.PASSABLE);
    slow[bounds.index(cell)] = true;
    return this;
  }

  /** Puts water in the block there. */
  public TestBlocks soak(BlockPos cell) {
    soaked[bounds.index(cell)] = true;
    return this;
  }

  public BlockShape shape(BlockPos cell) {
    return shape(cell.x(), cell.y(), cell.z());
  }

  @Override
  public GridBounds bounds() {
    return bounds;
  }

  @Override
  public BlockShape shape(int x, int y, int z) {
    return shapes[bounds.index(x, y, z)];
  }

  @Override
  public boolean blocksSight(int x, int y, int z) {
    return shape(x, y, z).blocksMovement();
  }

  @Override
  public int halfStepQuarters(int x, int y, int z) {
    return halfSteps[bounds.index(x, y, z)];
  }

  @Override
  public boolean slowsMovement(int x, int y, int z) {
    return slow[bounds.index(x, y, z)];
  }

  @Override
  public boolean waterlogged(int x, int y, int z) {
    return soaked[bounds.index(x, y, z)];
  }
}
