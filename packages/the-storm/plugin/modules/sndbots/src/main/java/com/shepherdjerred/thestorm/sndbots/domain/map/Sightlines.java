package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Arrays;
import java.util.List;

/**
 * {@link VoxelGrid#canSee} for very many pairs of eyes, each in the middle of its column. It walks
 * the same cells in the same order with the same arithmetic, without making an object per ray.
 */
final class Sightlines {

  /** Far wider than the rounding in a ray, so a ray this deep in a cell surely visits it. */
  private static final double MARGIN = 1.0e-6;

  private final GridBounds bounds;
  private final long[] opaque;
  private final int layer;
  private final double[] x;
  private final double[] y;
  private final double[] z;
  private final int[] cell;

  Sightlines(VoxelGrid grid, List<Vec3> eyes) {
    bounds = grid.bounds();
    opaque = Arrays.copyOf(grid.sight().toLongArray(), bounds.volume() / Long.SIZE + 1);
    layer = bounds.sizeX() * bounds.sizeZ();
    x = eyes.stream().mapToDouble(Vec3::x).toArray();
    y = eyes.stream().mapToDouble(Vec3::y).toArray();
    z = eyes.stream().mapToDouble(Vec3::z).toArray();
    cell = eyes.stream().mapToInt(eye -> bounds.index(BlockPos.of(eye))).toArray();
  }

  private boolean opaque(int index) {
    return (opaque[index >> 6] >>> index & 1) != 0;
  }

  /**
   * One worker's run of rays. It remembers the last column that stopped one, because the next ray
   * usually runs close by: three in four are settled by that column without walking any cells.
   */
  final class Watch {
    private final double[] low = new double[3];
    private final double[] high = new double[3];

    Watch() {
      // Before anything stops a ray: a point no ray gets to.
      Arrays.fill(low, Double.POSITIVE_INFINITY);
      Arrays.fill(high, Double.POSITIVE_INFINITY);
    }

    /** Whether nothing opaque lies on the ray from eye {@code a} to eye {@code b}. */
    boolean clear(int a, int b) {
      if (stopped(a, b)) return false;
      var hit = walk(a, b);
      if (hit < 0) return true;
      remember(hit);
      return false;
    }

    private boolean stopped(int a, int b) {
      var inverseX = 1 / (x[b] - x[a]);
      var inverseY = 1 / (y[b] - y[a]);
      var inverseZ = 1 / (z[b] - z[a]);
      var x0 = (low[0] - x[a]) * inverseX;
      var x1 = (high[0] - x[a]) * inverseX;
      var y0 = (low[1] - y[a]) * inverseY;
      var y1 = (high[1] - y[a]) * inverseY;
      var z0 = (low[2] - z[a]) * inverseZ;
      var z1 = (high[2] - z[a]) * inverseZ;
      var enters = Math.max(Math.max(Math.min(x0, x1), Math.min(z0, z1)), Math.min(y0, y1));
      var leaves = Math.min(Math.min(Math.max(x0, x1), Math.max(z0, z1)), Math.max(y0, y1));
      return Math.max(enters, 0) < Math.min(leaves, 1);
    }

    /** Keeps the unbroken opaque run up and down from {@code hit}, a little inside its faces. */
    private void remember(int hit) {
      var top = hit;
      while (top + layer < bounds.volume() && opaque(top + layer)) top += layer;
      var bottom = hit;
      while (bottom >= layer && opaque(bottom - layer)) bottom -= layer;
      var first = bounds.cell(bottom);
      low[0] = first.x() + MARGIN;
      low[1] = first.y() + MARGIN;
      low[2] = first.z() + MARGIN;
      high[0] = first.x() + 1 - MARGIN;
      high[1] = bounds.cell(top).y() + 1 - MARGIN;
      high[2] = first.z() + 1 - MARGIN;
    }
  }

  /**
   * The first opaque cell from eye {@code a} to eye {@code b}, or -1. The order matters: a ray
   * through an edge between cells picks its side by the way it is going.
   */
  private int walk(int a, int b) {
    var dx = x[b] - x[a];
    var dy = y[b] - y[a];
    var dz = z[b] - z[a];
    var deltaX = delta(dx);
    var deltaY = delta(dy);
    var deltaZ = delta(dz);
    var maxX = crossing(x[a], dx, deltaX);
    var maxY = crossing(y[a], dy, deltaY);
    var maxZ = crossing(z[a], dz, deltaZ);
    var strideX = (int) Math.signum(dx);
    var strideY = (int) Math.signum(dy) * layer;
    var strideZ = (int) Math.signum(dz) * bounds.sizeX();
    var at = cell[a];
    while (!opaque(at)) {
      // Each branch below leaves by the nearest face, and past 1 that face is beyond the target.
      if (Math.min(maxX, Math.min(maxY, maxZ)) > 1) return -1;
      if (maxX < maxY && maxX < maxZ) {
        at += strideX;
        maxX += deltaX;
      } else if (maxY < maxZ) {
        at += strideY;
        maxY += deltaY;
      } else {
        at += strideZ;
        maxZ += deltaZ;
      }
    }
    return at;
  }

  /** How much of the ray one cell takes along an axis; infinite when it does not move that way. */
  private static double delta(double along) {
    return along == 0 ? Double.POSITIVE_INFINITY : Math.abs(1 / along);
  }

  /** How far along the ray it first leaves its cell on an axis. */
  private static double crossing(double start, double along, double delta) {
    if (along == 0) return Double.POSITIVE_INFINITY;
    var from = Math.floor(start);
    return (along > 0 ? from + 1 - start : start - from) * delta;
  }
}
