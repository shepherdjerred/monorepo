package com.shepherdjerred.thestorm.sndbots.sim;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Optional;

/** How long a body that means to be elsewhere has been getting nowhere. */
final class StuckClock {

  /** Getting no further than {@link #REACH} in this long counts as stuck: 3 s. */
  static final int PATIENCE_TICKS = 60;

  static final double REACH = 1.5;

  private Optional<Vec3> anchor = Optional.empty();
  private int still;

  void reset() {
    anchor = Optional.empty();
    still = 0;
  }

  /**
   * Watches a tick; returns how many more ticks it has now been stuck for, which is all of them at
   * once when it first counts.
   */
  int tick(Vec3 at, boolean trying) {
    if (!trying || anchor.isEmpty() || anchor.orElseThrow().distance(at) > REACH) {
      anchor = Optional.of(at);
      still = 0;
      return 0;
    }
    still++;
    if (still < PATIENCE_TICKS) return 0;
    return still == PATIENCE_TICKS ? PATIENCE_TICKS : 1;
  }

  boolean stuck() {
    return still >= PATIENCE_TICKS;
  }
}
