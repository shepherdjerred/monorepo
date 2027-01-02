package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockView;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;
import java.util.Optional;

/**
 * A way on that an automaton has to dig or build for itself, as the body doing it sees it.
 *
 * @param life which of the automaton's lives it is for
 * @param from where the first step sets out
 * @param steps what is still to be walked
 * @param cleared the one block it may work on. Each may be the last it needs, so the automaton must
 *     find that there is still no way on foot before it starts on another.
 */
public record Toil(int life, BlockPos from, List<Step> steps, Optional<Labour> cleared) {

  /**
   * The next thing to do.
   *
   * @param before the way to where it is done from
   * @param stand where it is done from
   * @param labour what to do there; nothing if only walking is left
   * @param cleared whether it may be begun
   */
  public record Task(List<Waypoint> before, Vec3 stand, Optional<Labour> labour, boolean cleared) {}

  public Toil {
    steps = List.copyOf(steps);
  }

  /** What is next, as the blocks are in {@code now}. */
  public Task next(BlockView now) {
    var stand = from.feet();
    for (var n = 0; n < steps.size(); n++) {
      var step = steps.get(n);
      var labour = step.next(now);
      if (labour.isPresent()) return new Task(waypoints(n), stand, labour, labour.equals(cleared));
      stand = step.waypoint().pos();
    }
    return new Task(waypoints(steps.size()), stand, Optional.empty(), false);
  }

  private List<Waypoint> waypoints(int count) {
    return steps.subList(0, count).stream().map(Step::waypoint).toList();
  }
}
