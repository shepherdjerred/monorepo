package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;

/**
 * Resolve sessions when a skill fires, since module startup order and the player's life can change.
 */
final class SkillArenas {
  private final SkillRuntime runtime;
  private Predicate<UUID> arenaParticipant = _ -> false;

  SkillArenas(SkillRuntime runtime) {
    this.runtime = runtime;
  }

  void setParticipant(Predicate<UUID> participant) {
    this.arenaParticipant = participant;
  }

  /** Whether {@code player} earns skill progress: survival mode, outside any sealed world. */
  boolean survival(Player player) {
    return player.getGameMode() == GameMode.SURVIVAL
        && !runtime.isSealed(player.getWorld())
        && duel(player.getUniqueId()).isEmpty();
  }

  Optional<ArenaSessions.Duel> duel(UUID player) {
    return runtime
        .context()
        .services()
        .find(ArenaSessions.class)
        .flatMap(sessions -> sessions.duel(player));
  }

  void recordActivation(UUID player, String ability) {
    runtime
        .context()
        .services()
        .find(ArenaSessions.class)
        .ifPresent(sessions -> sessions.combatAction(player, false, ability));
  }

  boolean duelSkills(UUID player) {
    return duel(player)
            .filter(ArenaSessions.Duel::fighting)
            .filter(ArenaSessions.Duel::skills)
            .isPresent()
        && runtime.preferences(player).skillsEnabled();
  }

  boolean duelOpponent(Player attacker, Player victim) {
    return duelSkills(attacker.getUniqueId())
        && runtime
            .context()
            .services()
            .find(ArenaSessions.class)
            .filter(sessions -> sessions.canHit(attacker.getUniqueId(), victim.getUniqueId()))
            .isPresent();
  }

  /** Whether {@code player} is participating in a Mob Arena or duel outside a sealed world. */
  boolean inArena(Player player) {
    return !runtime.isSealed(player.getWorld())
        && (arenaParticipant.test(player.getUniqueId()) || duel(player.getUniqueId()).isPresent());
  }
}
