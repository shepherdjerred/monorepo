package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;

/** Steps through the cells a segment crosses, in order (Amanatides and Woo). */
final class RayWalker {
  int x;
  int y;
  int z;
  private final int stepX;
  private final int stepY;
  private final int stepZ;
  private final double deltaX;
  private final double deltaY;
  private final double deltaZ;
  private double maxX;
  private double maxY;
  private double maxZ;

  RayWalker(Vec3 from, Vec3 to) {
    x = (int) Math.floor(from.x());
    y = (int) Math.floor(from.y());
    z = (int) Math.floor(from.z());
    var dx = to.x() - from.x();
    var dy = to.y() - from.y();
    var dz = to.z() - from.z();
    stepX = (int) Math.signum(dx);
    stepY = (int) Math.signum(dy);
    stepZ = (int) Math.signum(dz);
    deltaX = stepX == 0 ? Double.POSITIVE_INFINITY : Math.abs(1 / dx);
    deltaY = stepY == 0 ? Double.POSITIVE_INFINITY : Math.abs(1 / dy);
    deltaZ = stepZ == 0 ? Double.POSITIVE_INFINITY : Math.abs(1 / dz);
    maxX = firstCrossing(from.x(), x, stepX, deltaX);
    maxY = firstCrossing(from.y(), y, stepY, deltaY);
    maxZ = firstCrossing(from.z(), z, stepZ, deltaZ);
  }

  private static double firstCrossing(double start, int cell, int step, double delta) {
    if (step == 0) {
      return Double.POSITIVE_INFINITY;
    }
    var toBoundary = step > 0 ? cell + 1 - start : start - cell;
    return toBoundary * delta;
  }

  /** Moves into the next cell; false once the segment ends before the next boundary. */
  boolean advance() {
    if (maxX < maxY && maxX < maxZ) {
      if (maxX > 1) {
        return false;
      }
      x += stepX;
      maxX += deltaX;
    } else if (maxY < maxZ) {
      if (maxY > 1) {
        return false;
      }
      y += stepY;
      maxY += deltaY;
    } else {
      if (maxZ > 1) {
        return false;
      }
      z += stepZ;
      maxZ += deltaZ;
    }
    return true;
  }
}
