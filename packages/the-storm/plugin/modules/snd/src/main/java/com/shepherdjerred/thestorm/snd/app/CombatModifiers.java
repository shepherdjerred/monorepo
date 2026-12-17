package com.shepherdjerred.thestorm.snd.app;

import java.util.UUID;

/**
 * Optional combat and objective modifiers supplied by another module (such as bot bonding proximity
 * perks). Looked up lazily via {@code Services.find(CombatModifiers.class)}; when absent, {@link
 * #NONE} leaves combat and bomb timings unchanged. Main thread only.
 */
public interface CombatModifiers {

  /** Identity modifiers: full incoming and outgoing damage and no bonus seconds off bomb fuses. */
  CombatModifiers NONE =
      new CombatModifiers() {
        @Override
        public double incomingDamageMultiplier(UUID victim) {
          return 1.0;
        }

        @Override
        public int bonusFuseSeconds(UUID combatant, String bombId) {
          return 0;
        }
      };

  /**
   * Multiplier applied to incoming damage on {@code victim} after resistance (e.g. {@code 0.9} for
   * 10% damage reduction). Callers clamp the returned factor to {@code [0.5, 1.0]}.
   */
  double incomingDamageMultiplier(UUID victim);

  /**
   * Multiplier applied to the damage {@code attacker}'s weapon hits deal (e.g. {@code 1.5} for a
   * bot's stat buffs). Callers clamp the returned factor to {@code [1.0, 2.0]}.
   */
  default double outgoingDamageMultiplier(UUID attacker) {
    return 1.0;
  }

  /**
   * Extra seconds shaved off a bomb arm or defuse attempt when {@code combatant} joins work on
   * {@code bombId}. Callers clamp the returned value to {@code [0, 3]}.
   */
  int bonusFuseSeconds(UUID combatant, String bombId);
}
