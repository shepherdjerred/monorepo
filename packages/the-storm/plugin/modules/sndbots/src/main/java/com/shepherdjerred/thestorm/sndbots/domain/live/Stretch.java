package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import java.util.List;
import java.util.stream.Stream;

/** A cuboid of blocks, such as the one a few steps depend on. */
public record Stretch(BlockPos low, BlockPos high) {
  /** A leap needs head room three blocks up, and a footing one down. */
  private static final int MARGIN = 1;

  private static final int HEADROOM = 3;

  /** The smallest that holds every one of {@code cells}. */
  public static Stretch of(Iterable<BlockPos> cells) {
    var low = cells.iterator().next();
    var high = low;
    for (var cell : cells) {
      low =
          new BlockPos(
              Math.min(low.x(), cell.x()),
              Math.min(low.y(), cell.y()),
              Math.min(low.z(), cell.z()));
      high =
          new BlockPos(
              Math.max(high.x(), cell.x()),
              Math.max(high.y(), cell.y()),
              Math.max(high.z(), cell.z()));
    }
    return new Stretch(low, high);
  }

  /** What {@code steps} taken from {@code from} depend on. */
  static Stretch around(BlockPos from, List<Step> steps) {
    var cells = Stream.concat(Stream.of(from), steps.stream().map(Step::cell)).toList();
    var walked = of(cells);
    return new Stretch(
        walked.low().offset(-MARGIN, -MARGIN, -MARGIN),
        walked.high().offset(MARGIN, HEADROOM, MARGIN));
  }
}
