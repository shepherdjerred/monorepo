package com.shepherdjerred.thestorm.sndbots.domain.team;

import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import java.util.Map;

/**
 * A soft shared-route preference; roles, reachability and individual personalities still matter. A
 * slot meant for one bot is not a preference: it goes to that bot.
 */
final class SquadCohesion {
  // A shared route may justify four blocks of extra travel, never a march across the whole yard.
  private static final double ROUTE_BONUS =
      TeamBrain.DISTANCE_WEIGHT
          * com.shepherdjerred.thestorm.sndbots.domain.map.TraversalCosts.walkingTicks(4)
          / TeamBrain.DISTANCE_SCALE;

  /** What its own slot is worth to a bot, and another's costs it: more than all else together. */
  private static final double OWN = 1e4;

  private SquadCohesion() {}

  static double fit(Map<CombatantId, Integer> groups, CombatantId bot, Slot slot, int lanes) {
    var owner = slot.owner();
    if (owner.isPresent()) return owner.orElseThrow().equals(bot) ? OWN : -OWN;
    var group = groups.getOrDefault(bot, -1);
    if (group < 0 || slot.lane() < 0 || lanes < 2) return 0;
    return slot.lane() == group % lanes ? ROUTE_BONUS : 0;
  }
}
