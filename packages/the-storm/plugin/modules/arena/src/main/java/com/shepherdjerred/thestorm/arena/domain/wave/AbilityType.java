package com.shepherdjerred.thestorm.arena.domain.wave;

/**
 * A boss ability. What {@code radius}, {@code power} and {@code count} mean depends on the type;
 * parameters a type does not use must be 0.
 */
public enum AbilityType {
  /** Lightning strikes every fighter within {@code radius}, dealing {@code power} damage. */
  LIGHTNING_AURA,
  /**
   * Lightning hits the nearest fighter within {@code radius}, then jumps up to {@code count} more
   * times to the nearest fighter within {@code radius} of the last one, {@code power} damage each.
   */
  CHAIN_LIGHTNING,
  /** Fighters within {@code radius} get nausea and slowness for {@code power} seconds. */
  DISORIENT,
  /** Summons {@code count} of the {@code summon} archetype around the boss. */
  SUMMON_ADDS,
  /**
   * Hurls fighters within {@code radius} away with strength {@code power} and deals twice {@code
   * power} damage.
   */
  KNOCKBACK_SLAM,
  /** Disables the shields of fighters within {@code radius} for {@code power} seconds. */
  SHIELD_BREAK,
  /**
   * The Creaking's heart: the boss takes no damage; fighters must hit its heart {@code count} times
   * to break it, which costs the boss {@code power} of its max health. The heart moves to another
   * mob spawn every cooldown.
   */
  HEART,
  /**
   * Parched King's Solar Obelisks: places {@code count} glowing obelisks that buff the boss and
   * pull fighters within {@code radius}; breaking all obelisks stuns the boss for {@code power}s.
   */
  SOLAR_OBELISKS,
  /**
   * Gale Sovereign's Gale Barrier: deflects grounded melee hits while spawning {@code count}
   * updraft geysers within {@code radius}; an aerial or ranged strike shatters the barrier for
   * {@code power}s of stun.
   */
  GALE_BARRIER,
  /**
   * Hexmaster's Hall of Mirrors: summons {@code count} mirage clones while channeling a {@code
   * radius}-block Hex Ruin ({@code power} damage); hitting the real boss cancels it and stuns him.
   */
  HALL_OF_MIRRORS,
  /**
   * Heartwood's Root Snare: telegraphed snare rings of {@code radius} blocks under fighters that
   * root grounded targets for {@code power}s (jumping avoids the snare).
   */
  ROOT_SNARE,
  /**
   * Warlord Gorrak's Storm Conduits: places {@code count} copper conduits; baiting his lightning
   * within {@code radius} blocks of a conduit overloads his armor and stuns him for {@code power}s.
   */
  STORM_CONDUITS,
  /**
   * Ravager's Bull Charge: locks onto a fighter up to {@code radius} blocks away and charges;
   * crashing into a pillar or wall stuns the Ravager for {@code power}s.
   */
  PILLAR_CHARGE,
  /**
   * Colossus's Shockwave Rings: slams the floor sending {@code count} expanding jumpable rings up
   * to {@code radius} blocks dealing {@code power} damage to grounded fighters.
   */
  SHOCKWAVE_RINGS,
  /**
   * Warden's Sculk Resonance: pulses Darkness with {@code count} breakable Sculk Resonators and
   * fires a telegraphed {@code radius}-block Sonic Corridor dealing {@code power} damage.
   */
  SCULK_RESONANCE,
}
