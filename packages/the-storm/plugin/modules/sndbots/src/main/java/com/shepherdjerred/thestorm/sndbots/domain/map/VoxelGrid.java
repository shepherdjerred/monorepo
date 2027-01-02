package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.BitSet;

/**
 * Bit layers over the map's cells: movement, sight, projectile and slow terrain. Cells outside the
 * bounds stop walking and nothing else.
 *
 * @param bounds the cuboid covered
 * @param movement cells a player cannot occupy
 * @param sight cells that hide what is behind them
 * @param projectile cells that stop arrows
 * @param slow cells that slow movement
 */
public record VoxelGrid(
    GridBounds bounds, BitSet movement, BitSet sight, BitSet projectile, BitSet slow)
    implements CellGrid {

  /** Construct a grid with no slow terrain, for explicitly authored synthetic fixtures. */
  public VoxelGrid(GridBounds bounds, BitSet movement, BitSet sight, BitSet projectile) {
    this(bounds, movement, sight, projectile, new BitSet());
  }

  /** Which layer a query asks about. */
  public enum Layer {
    MOVEMENT,
    SIGHT,
    PROJECTILE
  }

  public VoxelGrid {
    movement = (BitSet) movement.clone();
    sight = (BitSet) sight.clone();
    projectile = (BitSet) projectile.clone();
    slow = (BitSet) slow.clone();
    var volume = bounds.volume();
    if (movement.length() > volume
        || sight.length() > volume
        || projectile.length() > volume
        || slow.length() > volume) {
      throw new IllegalArgumentException("bit layers extend past the bounds");
    }
  }

  /** The grid of {@code blocks}. */
  public static VoxelGrid from(BlockClassification blocks) {
    var bounds = blocks.bounds();
    var movement = new BitSet(bounds.volume());
    var sight = new BitSet(bounds.volume());
    var projectile = new BitSet(bounds.volume());
    var slow = new BitSet(bounds.volume());
    var origin = bounds.origin();
    for (var y = 0; y < bounds.sizeY(); y++) {
      for (var z = 0; z < bounds.sizeZ(); z++) {
        for (var x = 0; x < bounds.sizeX(); x++) {
          var wx = origin.x() + x;
          var wy = origin.y() + y;
          var wz = origin.z() + z;
          var index = bounds.index(wx, wy, wz);
          var shape = blocks.shape(wx, wy, wz);
          movement.set(index, shape.blocksMovement());
          projectile.set(index, shape.blocksProjectile());
          sight.set(index, blocks.blocksSight(wx, wy, wz));
          slow.set(index, blocks.slowsMovement(wx, wy, wz));
        }
      }
    }
    return new VoxelGrid(bounds, movement, sight, projectile, slow);
  }

  @Override
  public boolean slowsBody(BlockPos feet) {
    return slows(feet) || slows(feet.up());
  }

  private boolean slows(BlockPos cell) {
    return bounds.contains(cell) && slow.get(bounds.index(cell.x(), cell.y(), cell.z()));
  }

  @Override
  public boolean blocks(int x, int y, int z, Layer layer) {
    if (!bounds.contains(x, y, z)) {
      return layer == Layer.MOVEMENT;
    }
    var index = bounds.index(x, y, z);
    return switch (layer) {
      case MOVEMENT -> movement.get(index);
      case SIGHT -> sight.get(index);
      case PROJECTILE -> projectile.get(index);
    };
  }

  /** Actual wooden-door state, captured on Paper and published as a fresh immutable grid. */
  public VoxelGrid withDoorState(BlockPos lower, boolean open) {
    if (!bounds.contains(lower)
        || !bounds.contains(lower.up())
        || blocksMovement(lower)
        || blocksMovement(lower.up())) {
      throw new IllegalArgumentException("door is outside navigable cells: " + lower);
    }
    var nextSight = (BitSet) sight.clone();
    var nextProjectile = (BitSet) projectile.clone();
    for (var cell : new BlockPos[] {lower, lower.up()}) {
      var index = bounds.index(cell);
      nextSight.set(index, !open);
      nextProjectile.set(index, !open);
    }
    return new VoxelGrid(bounds, movement, nextSight, nextProjectile, slow);
  }

  /** Region culling must allow visibility that becomes possible after a wooden door opens. */
  public VoxelGrid potentialSight() {
    var possible = (BitSet) sight.clone();
    var doors = (BitSet) projectile.clone();
    doors.andNot(movement);
    possible.andNot(doors);
    return new VoxelGrid(bounds, movement, possible, projectile, slow);
  }
}
