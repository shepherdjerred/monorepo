package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;
import java.util.Optional;

/**
 * One step of a path.
 *
 * @param cell where it ends
 * @param waypoint the same for the body to follow, and how it is made
 * @param ticks how long it takes, its labour included
 * @param labour what to break and place first, in order, from where the last step ended
 */
public record Step(BlockPos cell, Waypoint waypoint, double ticks, List<Labour> labour) {
  public Step {
    labour = List.copyOf(labour);
  }

  /** How much of {@link #ticks} is breaking and placing. */
  public int labourTicks() {
    return labour.stream().mapToInt(Labour::ticks).sum();
  }

  /** The first of its labour still to be done. */
  Optional<Labour> next(BlockView blocks) {
    return labour.stream().filter(work -> !work.done(blocks)).findFirst();
  }
}
