package com.shepherdjerred.thestorm.sndbots.domain.bond;

import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Lever;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Levers;

/** Applies {@link BondLevel} proximity aura boosts to a bot's {@link Levers}. */
public final class BondLevers {

  private BondLevers() {}

  /**
   * Returns {@code base} boosted by {@code level}'s proximity aura bonuses, clamped strictly within
   * each lever's legal range. Superhuman levers are already past every boost and are kept.
   */
  public static Levers boosted(Levers base, BondLevel level) {
    if (base.superhuman()
        || (level.reactionBoostFrac() == 0.0
            && level.aimBoostFrac() == 0.0
            && level.coordinationBoost() == 0.0)) {
      return base;
    }
    var reaction = Lever.REACTION_MS.clamp(base.reactionMs() * (1.0 - level.reactionBoostFrac()));
    var aim = Lever.AIM_ERROR_DEG.clamp(base.aimErrorDeg() * (1.0 - level.aimBoostFrac()));
    var coordination = Lever.COORDINATION.clamp(base.coordination() + level.coordinationBoost());
    return new Levers(
        reaction,
        aim,
        base.turnRateDegPerTick(),
        base.cps(),
        base.predictionQuality(),
        base.decisionTemperature(),
        base.awarenessRadius(),
        coordination,
        base.technique(),
        base.aggression(),
        false);
  }
}
