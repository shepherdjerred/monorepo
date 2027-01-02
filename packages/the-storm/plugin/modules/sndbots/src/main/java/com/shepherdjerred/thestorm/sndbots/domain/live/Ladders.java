package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footing;
import com.shepherdjerred.thestorm.sndbots.domain.map.Moves;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;

/** The one step the map has that no body can make. */
final class Ladders {
  private Ladders() {}

  /**
   * Whether a step is a level diagonal between two ladders past a corner that holds nothing up: the
   * map has such steps, and a body that tries one falls, so no planner uses them.
   */
  static boolean unheld(Footing footing, BlockPos from, Moves moves, int move) {
    if (moves.hop(move) != Hop.WALK) return false;
    var toX = moves.x(move);
    var toZ = moves.z(move);
    var y = from.y();
    if (toX == from.x() || toZ == from.z() || moves.y(move) != y) return false;
    return footing.climbs(from.x(), y, from.z())
        && footing.climbs(toX, y, toZ)
        && !(footing.node(toX, y, from.z()) && footing.node(from.x(), y, toZ));
  }
}
