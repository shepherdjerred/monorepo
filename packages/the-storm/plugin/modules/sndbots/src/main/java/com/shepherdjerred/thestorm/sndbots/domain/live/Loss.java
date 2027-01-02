package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.List;

/**
 * That a search found everywhere an automaton can walk to, and not where it was sent. It is
 * remembered for a while, so that the automaton does not turn back for the same end every thought.
 *
 * @param end where it was sent
 * @param tick when it was found out
 * @param revision of the blocks then
 */
record Loss(Vec3 end, long tick, long revision) {
  private static final long REMEMBERED_TICKS = 100;

  /** An end that has moved less than this is the same one. */
  private static final double SAME_END = 2;

  /** How far beside the straight way there the ground matters. */
  private static final int BESIDE = 8;

  /** Whether {@code now} is still out of reach, as far as is known. */
  boolean holds(Vec3 now, Pilot.Scene scene) {
    if (scene.tick() - tick >= REMEMBERED_TICKS || end.distance(now) > SAME_END) return false;
    var between = Stretch.of(List.of(Starts.base(scene.self().pos()), Starts.base(end)));
    return !scene
        .blocks()
        .changedSince(
            revision,
            between.low().offset(-BESIDE, -BESIDE, -BESIDE),
            between.high().offset(BESIDE, BESIDE, BESIDE));
  }
}
