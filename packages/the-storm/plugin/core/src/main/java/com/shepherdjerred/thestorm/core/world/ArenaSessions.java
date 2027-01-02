package com.shepherdjerred.thestorm.core.world;

import java.util.Optional;
import java.util.UUID;

/** Whether a player is inside an arena session. */
public interface ArenaSessions {
  boolean contains(UUID player);

  /** Each new life gets its own identity for transient effects and cooldowns. */
  record Duel(long life, boolean fighting, boolean skills, boolean spells) {}

  default Optional<Duel> duel(UUID player) {
    return Optional.empty();
  }

  /** Successful combat ability activations in the currently equipped duel life. */
  default void combatAction(UUID player, boolean spell, String ability) {}

  default boolean canHit(UUID attacker, UUID victim) {
    return false;
  }

  default boolean allies(UUID player, UUID other) {
    return false;
  }
}
