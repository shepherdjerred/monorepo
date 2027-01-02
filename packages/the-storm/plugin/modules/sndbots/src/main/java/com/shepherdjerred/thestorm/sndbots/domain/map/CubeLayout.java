package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;

/**
 * How the cubes over some bounds are numbered, and the cells in each.
 *
 * @param low the cube with the lowest coordinates
 * @param sizeX cubes along x
 * @param sizeY cubes along y
 * @param sizeZ cubes along z
 */
record CubeLayout(Cube low, int sizeX, int sizeY, int sizeZ) {

  /** Cells in a cube. */
  static final int CELLS = Cube.SIZE * Cube.SIZE * Cube.SIZE;

  private static final int MASK = Cube.SIZE - 1;

  static CubeLayout over(GridBounds bounds) {
    var low = Cube.of(bounds.origin());
    var high =
        Cube.of(bounds.origin().offset(bounds.sizeX() - 1, bounds.sizeY() - 1, bounds.sizeZ() - 1));
    return new CubeLayout(
        low, high.x() - low.x() + 1, high.y() - low.y() + 1, high.z() - low.z() + 1);
  }

  int count() {
    return sizeX * sizeY * sizeZ;
  }

  /** The number of the cube a cell inside the bounds is in. */
  int cube(int x, int y, int z) {
    return index(
        (x >> Cube.BITS) - low.x(), (y >> Cube.BITS) - low.y(), (z >> Cube.BITS) - low.z());
  }

  private int index(int x, int y, int z) {
    return (y * sizeZ + z) * sizeX + x;
  }

  /** Where in its cube a cell is. */
  static int cell(int x, int y, int z) {
    return ((y & MASK) << (2 * Cube.BITS)) | ((z & MASK) << Cube.BITS) | (x & MASK);
  }

  /** The cube numbered {@code index}. */
  Cube at(int index) {
    var layer = index / sizeX;
    return new Cube(low.x() + index % sizeX, low.y() + layer / sizeZ, low.z() + layer % sizeZ);
  }

  /** Whether any cube touching the box between two corners has {@code mark} set. */
  boolean any(BlockPos from, BlockPos to, java.util.function.IntPredicate mark) {
    var first = Cube.of(from);
    var last = Cube.of(to);
    for (var y = Math.max(first.y() - low.y(), 0);
        y <= Math.min(last.y() - low.y(), sizeY - 1);
        y++) {
      for (var z = Math.max(first.z() - low.z(), 0);
          z <= Math.min(last.z() - low.z(), sizeZ - 1);
          z++) {
        for (var x = Math.max(first.x() - low.x(), 0);
            x <= Math.min(last.x() - low.x(), sizeX - 1);
            x++) {
          if (mark.test(index(x, y, z))) return true;
        }
      }
    }
    return false;
  }
}
