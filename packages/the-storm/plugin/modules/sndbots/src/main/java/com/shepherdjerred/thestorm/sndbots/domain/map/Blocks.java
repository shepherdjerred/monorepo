package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;

/**
 * What each cell of a cuboid is made of, as far as walking, seeing and shooting care, a byte a cell
 * in {@link Cube}s. Cells outside the bounds are empty, though as a {@link CellGrid} they stop
 * walking.
 */
public abstract sealed class Blocks implements BlockClassification, CellGrid
    permits BlockGrid, BlockView {

  private final GridBounds bounds;
  final CubeLayout layout;
  final byte[][] cubes;

  Blocks(GridBounds bounds, CubeLayout layout, byte[][] cubes) {
    this.bounds = bounds;
    this.layout = layout;
    this.cubes = cubes;
  }

  private Block cell(int x, int y, int z) {
    if (!bounds.contains(x, y, z)) {
      throw new IllegalArgumentException("outside bounds: " + x + ", " + y + ", " + z);
    }
    return Block.of(code(x, y, z));
  }

  /** The code of the block at a cell inside the bounds. */
  final byte code(int x, int y, int z) {
    return cubes[layout.cube(x, y, z)][CubeLayout.cell(x, y, z)];
  }

  /** What is at {@code cell}; nothing outside the bounds. */
  public final Block at(BlockPos cell) {
    return bounds.contains(cell) ? cell(cell.x(), cell.y(), cell.z()) : Block.AIR;
  }

  /** The shape at {@code cell}, passable outside the bounds. */
  public final BlockShape shape(BlockPos cell) {
    return at(cell).shape();
  }

  @Override
  public final boolean blocks(int x, int y, int z, VoxelGrid.Layer layer) {
    if (!bounds.contains(x, y, z)) return layer == VoxelGrid.Layer.MOVEMENT;
    var block = cell(x, y, z);
    return switch (layer) {
      case MOVEMENT -> block.shape().blocksMovement();
      case PROJECTILE -> block.shape().blocksProjectile();
      case SIGHT -> block.opaque();
    };
  }

  @Override
  public final boolean slowsBody(BlockPos feet) {
    return at(feet).slow() || at(feet.up()).slow();
  }

  @Override
  public final GridBounds bounds() {
    return bounds;
  }

  @Override
  public final BlockShape shape(int x, int y, int z) {
    return cell(x, y, z).shape();
  }

  @Override
  public final boolean blocksSight(int x, int y, int z) {
    return cell(x, y, z).opaque();
  }

  @Override
  public final int halfStepQuarters(int x, int y, int z) {
    return cell(x, y, z).halfSteps();
  }

  @Override
  public final boolean slowsMovement(int x, int y, int z) {
    return cell(x, y, z).slow();
  }

  @Override
  public final boolean waterlogged(int x, int y, int z) {
    return cell(x, y, z).waterlogged();
  }
}
