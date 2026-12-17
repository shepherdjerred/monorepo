package com.shepherdjerred.thestorm.mobs.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.mobs.domain.level.Progression;
import java.util.UUID;
import java.util.function.ToLongFunction;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;

/**
 * The server runs vanilla Normal; this restores Hard's extra mob damage as a player progresses.
 * Damage a non-player creature causes to a human (melee, projectiles, explosions, fangs and potions
 * it throws) is multiplied by the victim's own {@link Progression#playerDamageFactor}: exactly
 * Normal for a new player, Hard's 1.5 once fully progressed. This mirrors the damage vanilla's
 * difficulty scales, which is likewise keyed on a living non-player cause. Sealed minigame worlds
 * keep their own rules.
 */
final class ProgressionDamageListener implements Listener {

  private final Progression progression;
  private final SealedWorlds sealed;
  private final ToLongFunction<UUID> activeMillis;

  ProgressionDamageListener(
      Progression progression, SealedWorlds sealed, ToLongFunction<UUID> activeMillis) {
    this.progression = progression;
    this.sealed = sealed;
    this.activeMillis = activeMillis;
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void onDamage(EntityDamageByEntityEvent event) {
    if (!(event.getEntity() instanceof Player player)
        || !Humans.isHuman(player)
        || sealed.isSealed(player.getWorld())
        || !(event.getDamageSource().getCausingEntity() instanceof LivingEntity cause)
        || cause instanceof Player) {
      return;
    }
    var factor = progression.playerDamageFactor(activeMillis.applyAsLong(player.getUniqueId()));
    if (factor > 1) {
      event.setDamage(event.getDamage() * factor);
    }
  }
}
