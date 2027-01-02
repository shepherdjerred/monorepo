package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.Collection;

/** Where a search is going. */
public interface Goal {

  boolean reached(int x, int y, int z);

  /** Ticks still to go at {@code pace}. Paths are the cheapest only if this is never too many. */
  double remaining(int x, int y, int z, Pace pace);

  /** How far it is in a straight line, in blocks: what counts when there is no way to it. */
  double apart(int x, int y, int z);

  /** Ticks still to go by someone else's reckoning, such as a coarse map of the whole field. */
  @FunctionalInterface
  interface Guide {
    double ticks(int x, int y, int z);
  }

  /** Any cell of some place described by the caller. */
  @FunctionalInterface
  interface Place {
    boolean contains(int x, int y, int z);
  }

  static Goal at(BlockPos cell) {
    return within(cell, 0);
  }

  /** Any cell at most {@code reach} away along each axis. */
  static Goal within(BlockPos centre, int reach) {
    var low = centre.offset(-reach, -reach, -reach);
    var high = centre.offset(reach, reach, reach);
    return in(low, high, (x, y, z) -> true);
  }

  /** Any of {@code cells}, such as the cells joining two regions. */
  static Goal anyOf(Collection<BlockPos> cells) {
    if (cells.isEmpty()) throw new IllegalArgumentException("a goal needs somewhere to go");
    return CellSet.of(cells);
  }

  /** Any cell of {@code place} in the box with corners {@code low} and {@code high}. */
  static Goal in(BlockPos low, BlockPos high, Place place) {
    return new Box(low, high, place);
  }

  /** The same goal, making for it by whichever reckoning says it is further. */
  default Goal guided(Guide guide) {
    var goal = this;
    return new Goal() {
      @Override
      public boolean reached(int x, int y, int z) {
        return goal.reached(x, y, z);
      }

      @Override
      public double remaining(int x, int y, int z, Pace pace) {
        return Math.max(goal.remaining(x, y, z, pace), guide.ticks(x, y, z));
      }

      @Override
      public double apart(int x, int y, int z) {
        return goal.apart(x, y, z);
      }
    };
  }
}
