package com.shepherdjerred.thestorm.towns.adapter.paper;

import org.bukkit.damage.DamageSource;
import org.bukkit.entity.AbstractVillager;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LightningStrike;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.AreaEffectCloudApplyEvent;
import org.bukkit.event.entity.EntityCombustByEntityEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.EntityTransformEvent;
import org.bukkit.event.entity.PotionSplashEvent;
import org.jspecify.annotations.Nullable;

/**
 * Keeps the villagers and traders of a Skylands place alive: mobs, what mobs shoot or throw, and
 * lightning neither hurt nor turn them, and monsters leave them alone. Falls, drowning and the void
 * still hurt them. What players do to them is {@link CombatListener}'s business, and lightning
 * turning them is {@link ContactListener}'s.
 */
final class PlaceVillagerListener implements Listener {

  private final Guard guard;

  PlaceVillagerListener(Guard guard) {
    this.guard = guard;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onDamage(EntityDamageEvent event) {
    if (!isKept(event.getEntity())) {
      return;
    }
    var damager = event instanceof EntityDamageByEntityEvent hit ? hit.getDamager() : null;
    if (isMobs(event.getDamageSource()) || isMobs(damager)) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onCombust(EntityCombustByEntityEvent event) {
    if (isKept(event.getEntity()) && isMobs(event.getCombuster())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onSplash(PotionSplashEvent event) {
    if (!isMobs(event.getPotion())) {
      return;
    }
    for (var victim : event.getAffectedEntities()) {
      if (isKept(victim)) {
        event.setIntensity(victim, 0);
      }
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onCloud(AreaEffectCloudApplyEvent event) {
    if (event.getEntity().getSource() instanceof Mob) {
      event.getAffectedEntities().removeIf(this::isKept);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onInfection(EntityTransformEvent event) {
    if (event.getTransformReason() == EntityTransformEvent.TransformReason.INFECTION
        && isKept(event.getEntity())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onTarget(EntityTargetLivingEntityEvent event) {
    if (event.getEntity() instanceof Enemy && isKept(event.getTarget())) {
      event.setCancelled(true);
    }
  }

  /** Looks at the kind of creature first, so most events never reach the land lookup. */
  private boolean isKept(@Nullable Entity entity) {
    return entity instanceof AbstractVillager && guard.land(entity).isPlace();
  }

  private boolean isMobs(DamageSource source) {
    return guard.culprit(source).isEmpty()
        && (isMobs(source.getCausingEntity()) || isMobs(source.getDirectEntity()));
  }

  /** A mob, something a mob shot or threw, or lightning, with no player behind it. */
  private boolean isMobs(@Nullable Entity entity) {
    return switch (entity) {
      case null -> false;
      case Projectile projectile -> projectile.getShooter() instanceof Mob mob && isMobs(mob);
      case Mob _, LightningStrike _ -> guard.culprit(entity).isEmpty();
      default -> false;
    };
  }
}
