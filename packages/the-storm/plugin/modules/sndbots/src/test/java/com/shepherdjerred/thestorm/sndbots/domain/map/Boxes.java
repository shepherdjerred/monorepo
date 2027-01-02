package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;

/** Changes ground that changes, a box at a time. */
public final class Boxes {
  private Boxes() {}

  /** Makes everything from {@code low} to {@code high}, both included, of {@code block}. */
  public static void fill(BlockGrid ground, BlockPos low, BlockPos high, Block block) {
    for (var x = low.x(); x <= high.x(); x++)
      for (var y = low.y(); y <= high.y(); y++)
        for (var z = low.z(); z <= high.z(); z++) ground.set(new BlockPos(x, y, z), block);
  }
}
