package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockClassification;
import java.util.List;

/**
 * Finds the next stretch of a way over the blocks as they are now. Takes only values and block
 * reads, so that it could be answered by native code instead. Not for two threads at once.
 */
public interface ShortRange {

  LivePath find(BlockClassification blocks, SearchRequest request);

  Recheck recheck(BlockClassification blocks, Ahead ahead);

  /**
   * The next part of a path, to be looked at again.
   *
   * @param from where the last step made ended, or the cell the body set out from
   * @param steps what is still to be walked
   * @param count how many of them to look at
   * @param abilities what the path was found with, its blocks and tools as they are now
   */
  record Ahead(BlockPos from, List<Step> steps, int count, Abilities abilities) {
    public Ahead {
      steps = List.copyOf(steps);
      if (count < 0) throw new IllegalArgumentException("negative count");
    }
  }
}
