package com.shepherdjerred.thestorm.sndbots.domain.map;

import java.util.function.IntConsumer;

/**
 * Shares out the independent pieces of a bake. The domain owns no threads, so the caller decides
 * who does the work. Pieces may run in any order and at the same time, and each writes only its own
 * result, so the outcome never depends on how they were shared.
 */
@FunctionalInterface
public interface Workshare {

  /** Does every piece in turn on the calling thread. */
  Workshare ALONE =
      (count, piece) -> {
        for (var index = 0; index < count; index++) piece.accept(index);
      };

  /** Runs {@code piece} for every index below {@code count} and returns once all are done. */
  void each(int count, IntConsumer piece);
}
