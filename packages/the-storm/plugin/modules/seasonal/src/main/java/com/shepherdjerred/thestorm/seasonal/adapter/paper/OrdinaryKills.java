package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.util.EnumSet;
import java.util.Optional;
import java.util.Set;
import org.bukkit.GameMode;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;

/**
 * Which kills count for seasonal drops and mob metrics: a player killed a naturally spawned mob
 * outside the minigame worlds. Spawner, egg, command and plugin spawns (arena waves, bots) do not.
 */
final class OrdinaryKills {

  private static final NamespacedKey ARENA_ENTITY = new NamespacedKey("thestorm", "arena_entity");
  private static final Set<SpawnReason> FARMED =
      EnumSet.of(
          SpawnReason.SPAWNER,
          SpawnReason.TRIAL_SPAWNER,
          SpawnReason.SPAWNER_EGG,
          SpawnReason.COMMAND,
          SpawnReason.CUSTOM);

  private final SealedWorlds sealed;

  OrdinaryKills(SealedWorlds sealed) {
    this.sealed = sealed;
  }

  /** The player who made an ordinary kill of {@code victim}. */
  Optional<Player> killer(LivingEntity victim) {
    var killer = victim.getKiller();
    if (killer == null
        || killer.getGameMode() != GameMode.SURVIVAL
        || sealed.isSealed(killer.getWorld())
        || victim instanceof Player
        || sealed.isSealed(victim.getWorld().getName())
        || victim.getPersistentDataContainer().has(ARENA_ENTITY)
        || FARMED.contains(victim.getEntitySpawnReason())) {
      return Optional.empty();
    }
    return Optional.of(killer);
  }
}
