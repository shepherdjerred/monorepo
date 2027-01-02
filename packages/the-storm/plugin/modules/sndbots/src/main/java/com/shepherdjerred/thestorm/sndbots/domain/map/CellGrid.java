package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Optional;

/**
 * Which cells of a cuboid stop bodies, arrows and sight, whether as a map was baked ({@link
 * VoxelGrid}) or as a battlefield is now ({@link BlockView}). Cells outside the bounds stop walking
 * and nothing else.
 */
public interface CellGrid {

  GridBounds bounds();

  /** Whether the cell stops {@code layer}. */
  boolean blocks(int x, int y, int z, VoxelGrid.Layer layer);

  /** Whether a standing body occupies slow terrain at its feet or head. */
  boolean slowsBody(BlockPos feet);

  default boolean blocks(BlockPos cell, VoxelGrid.Layer layer) {
    return blocks(cell.x(), cell.y(), cell.z(), layer);
  }

  default boolean blocksMovement(BlockPos cell) {
    return blocks(cell, VoxelGrid.Layer.MOVEMENT);
  }

  /** Whether a straight line from {@code from} to {@code to} crosses nothing that blocks sight. */
  default boolean canSee(Vec3 from, Vec3 to) {
    return raycast(from, to, VoxelGrid.Layer.SIGHT).isEmpty();
  }

  /**
   * The first cell on the segment from {@code from} to {@code to} that blocks {@code layer}, or
   * empty if the whole segment is clear. Walks the cells the segment crosses (Amanatides and Woo),
   * so the cost is a few nanoseconds per cell.
   */
  default Optional<BlockPos> raycast(Vec3 from, Vec3 to, VoxelGrid.Layer layer) {
    var walker = new RayWalker(from, to);
    do {
      if (blocks(walker.x, walker.y, walker.z, layer)) {
        return Optional.of(new BlockPos(walker.x, walker.y, walker.z));
      }
    } while (walker.advance());
    return Optional.empty();
  }
}
