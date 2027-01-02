package com.shepherdjerred.thestorm.sndbots.domain.map;

import java.util.BitSet;

/** Which regions of a map can see which. */
interface RegionPairs {

  /** Whether someone in region {@code a} might see someone in region {@code b}. */
  boolean canSee(int a, int b);

  /** Every answer: bit {@code a * count + b} is set when region a can see region b. */
  BitSet table();

  /** Answers worked out before, as a stored artifact carries them. */
  static RegionPairs of(BitSet table, int count) {
    var kept = (BitSet) table.clone();
    return new RegionPairs() {
      @Override
      public boolean canSee(int a, int b) {
        return kept.get(a * count + b);
      }

      @Override
      public BitSet table() {
        return (BitSet) kept.clone();
      }
    };
  }
}
