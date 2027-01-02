package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.List;

/**
 * Where an automaton is being sent.
 *
 * @param planned the way there on the map made before the battle, if it has one
 * @param end where it is to end up
 */
public record Errand(List<Waypoint> planned, Vec3 end) {
  public Errand {
    planned = List.copyOf(planned);
  }

  /** Along {@code planned}, which must lead somewhere. */
  public static Errand along(List<Waypoint> planned) {
    return new Errand(planned, planned.getLast().pos());
  }

  /** To {@code end}, by whatever way there is. */
  public static Errand to(Vec3 end) {
    return new Errand(List.of(), end);
  }
}
