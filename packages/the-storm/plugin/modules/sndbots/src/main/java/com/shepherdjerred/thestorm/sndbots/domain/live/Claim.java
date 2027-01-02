package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;

/**
 * An automaton's claim to dig or build a way from where it is cut off to where it is sent. Its
 * friends in the same place wait and use that way, rather than each make a hole of their own.
 *
 * @param digger who makes the way
 * @param here everywhere it can walk to
 * @param beyond everywhere that can be walked to from where it is sent
 * @param end where it is sent
 */
public record Claim(CombatantView digger, Reach here, Reach beyond, BlockPos end) {

  /** Ends this near each other are behind the same wall, if neither can be stood on. */
  private static final double BESIDE = 8;

  /** Whether {@code other}, by a friend, is for a way that would serve this one as well. */
  public boolean sameWayAs(Claim other) {
    return digger.team().equals(other.digger.team())
        && holds(here, other.digger)
        && holds(other.here, digger)
        && (holds(beyond, other.end) || end.feet().distance(other.end.feet()) <= BESIDE);
  }

  private static boolean holds(Reach reach, CombatantView body) {
    return holds(reach, Starts.base(body.pos()));
  }

  private static boolean holds(Reach reach, BlockPos cell) {
    return reach.contains(cell.x(), cell.y(), cell.z());
  }
}
