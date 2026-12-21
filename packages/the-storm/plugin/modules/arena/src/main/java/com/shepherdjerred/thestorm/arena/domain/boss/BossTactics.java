package com.shepherdjerred.thestorm.arena.domain.boss;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.wave.AbilitySpec;
import com.shepherdjerred.thestorm.arena.domain.wave.AbilityType;
import java.time.Duration;
import java.util.List;

/** A fixed-party encounter gains pressure in its final phase without instant, stacked casts. */
public final class BossTactics {
  private BossTactics() {}

  public static List<AbilitySpec> abilities(List<AbilitySpec> base, int players, boolean enraged) {
    if (players < 1 || players > 4) {
      throw new IllegalArgumentException("boss parties must have 1-4 fighters");
    }
    return base.stream()
        .map(ability -> {
          var count =
              switch (ability.type()) {
                case SUMMON_ADDS ->
                    Math.min(
                        20,
                        (int) Math.ceil(ability.count() * (1 + (players - 1) * 0.5))
                            + (enraged ? 1 : 0));
                case HEART -> Math.min(20, ability.count() + players - 1);
                default -> ability.count();
              };
          var cooldown =
              enraged && ability.type() != AbilityType.HEART
                  ? Duration.ofMillis(Math.max(3000, ability.cooldown().toMillis() * 3 / 4))
                  : ability.cooldown();
          return new AbilitySpec(
              ability.type(), cooldown, ability.radius(), ability.power(), count, ability.summon());
        })
        .toList();
  }

  public static String warning(AbilityType type) {
    return switch (type) {
      case LIGHTNING_AURA -> ArenaCopy.bossWarnLightningAura();
      case CHAIN_LIGHTNING -> ArenaCopy.bossWarnChainLightning();
      case DISORIENT -> ArenaCopy.bossWarnDisorient();
      case SUMMON_ADDS -> ArenaCopy.bossWarnSummonAdds();
      case KNOCKBACK_SLAM -> ArenaCopy.bossWarnKnockbackSlam();
      case SHIELD_BREAK -> ArenaCopy.bossWarnShieldBreak();
      case HEART -> ArenaCopy.bossWarnHeart();
      case SOLAR_OBELISKS -> ArenaCopy.bossWarnSolarObelisks();
      case GALE_BARRIER -> ArenaCopy.bossWarnGaleBarrier();
      case HALL_OF_MIRRORS -> ArenaCopy.bossWarnHallOfMirrors();
      case ROOT_SNARE -> ArenaCopy.bossWarnRootSnare();
      case STORM_CONDUITS -> ArenaCopy.bossWarnStormConduits();
      case PILLAR_CHARGE -> ArenaCopy.bossWarnPillarCharge();
      case SHOCKWAVE_RINGS -> ArenaCopy.bossWarnShockwaveRings();
      case SCULK_RESONANCE -> ArenaCopy.bossWarnSculkResonance();
    };
  }
}
