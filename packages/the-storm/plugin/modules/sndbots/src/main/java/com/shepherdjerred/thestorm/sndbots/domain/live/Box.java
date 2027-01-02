package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;

/** The cells of a place between two corners, both included. */
record Box(BlockPos low, BlockPos high, Goal.Place place) implements Goal {

  @Override
  public boolean reached(int x, int y, int z) {
    return x >= low.x()
        && x <= high.x()
        && y >= low.y()
        && y <= high.y()
        && z >= low.z()
        && z <= high.z()
        && place.contains(x, y, z);
  }

  @Override
  public double remaining(int x, int y, int z, Pace pace) {
    return pace.fewest(
        gap(x, low.x(), high.x()), gap(y, low.y(), high.y()), gap(z, low.z(), high.z()));
  }

  @Override
  public double apart(int x, int y, int z) {
    var dx = (double) gap(x, low.x(), high.x());
    var dy = (double) gap(y, low.y(), high.y());
    var dz = (double) gap(z, low.z(), high.z());
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  private static int gap(int at, int low, int high) {
    return at < low ? low - at : at > high ? high - at : 0;
  }
}
