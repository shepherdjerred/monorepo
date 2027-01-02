package com.shepherdjerred.thestorm.landmarks.adapter.paper.boss;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;

/** A move of a boss in the world. */
interface Act {

  /**
   * Begins it.
   *
   * @param boss where the boss is
   */
  void begin(Spot boss);

  /** Call this every tick, whether or not it has begun. */
  void tick(Spot boss);

  /** Whether players have to watch it now, so that no other move may begin. */
  boolean busy();

  /** Whether it keeps every hit off the boss. */
  default boolean shields() {
    return false;
  }

  /** Takes everything it made out of the world. */
  default void stop() {}
}
