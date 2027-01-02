package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Situation;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import java.util.Optional;

/**
 * The enemy a bot is after, for when its tactics are at a loss on their map. That is what becomes
 * of them in a cellar whose roof has been blown off, as the map has no way out of it. A bot that
 * went home then would turn its back on the enemy it jumped in for, and come back once it was out.
 */
final class Chase {
  /** How long it goes on for an enemy it does not see. */
  private static final long TICKS = 100;

  /** An enemy further off than this is not worth it. */
  private static final double NEAR = 10;

  private Vec3 end = Vec3.ZERO;
  private long until = Long.MIN_VALUE;

  /** Tactics that are not at a loss send the bot to {@code goal} at {@code tick} to do that. */
  void sent(Option option, Vec3 goal, long tick) {
    if (option == Option.ENGAGE || option == Option.HUNT) after(goal, tick);
    else until = Long.MIN_VALUE;
  }

  private void after(Vec3 enemy, long tick) {
    end = enemy;
    until = tick + TICKS;
  }

  /** Where the bot is to go on to, if it is after somebody near. */
  Optional<Vec3> on(Situation situation) {
    var feet = situation.self().pos();
    situation
        .percept()
        .nearestVisible()
        .filter(enemy -> enemy.pos().distance(feet) <= NEAR)
        .ifPresent(enemy -> after(enemy.pos(), situation.now()));
    return Optional.of(end)
        .filter(enemy -> situation.now() < until && enemy.distance(feet) <= NEAR);
  }
}
