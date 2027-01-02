package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.EventMobs;
import java.util.EnumSet;
import java.util.Set;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityCombustByEntityEvent;
import org.bukkit.event.entity.EntityCombustEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDamageEvent.DamageCause;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityTargetEvent;
import org.bukkit.event.entity.EntityTransformEvent;
import org.bukkit.event.entity.ExplosionPrimeEvent;

/** Keeps the mobs of an event to the event: only players hurt them, and they drop nothing. */
record EventMobListener(EventMobs mobs) implements Listener {
  /** Harm without a hitter that players can still cause. */
  private static final Set<DamageCause> LASTING =
      EnumSet.of(
          DamageCause.POISON,
          DamageCause.WITHER,
          DamageCause.MAGIC,
          DamageCause.FIRE_TICK,
          DamageCause.THORNS,
          DamageCause.KILL,
          DamageCause.VOID);

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onHurt(EntityDamageEvent event) {
    var mob = mobs.find(event.getEntity());
    if (mob == null) return;
    if (event.getDamageSource().getCausingEntity() instanceof Player player) {
      mob.hurt(event, player);
    } else if (!LASTING.contains(event.getCause())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void onHit(EntityDamageByEntityEvent event) {
    if (!(event.getEntity() instanceof Player player)) return;
    if (event.getDamageSource().getCausingEntity() instanceof LivingEntity hitter) {
      var mob = mobs.find(hitter);
      if (mob != null) mob.hits(player, event);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void onDeath(EntityDeathEvent event) {
    if (mobs.find(event.getEntity()) == null) return;
    if (event.isCancelled()) return;
    event.getDrops().clear();
    mobs.died(event.getEntity());
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPrime(ExplosionPrimeEvent event) {
    var mob = mobs.find(event.getEntity());
    if (mob == null) return;
    event.setCancelled(true);
    mob.blows();
  }

  @EventHandler(ignoreCancelled = true)
  void onTarget(EntityTargetEvent event) {
    if (mobs.find(event.getEntity()) == null || event.getTarget() == null) return;
    if (!(event.getTarget() instanceof Player)) event.setCancelled(true);
  }

  @EventHandler(ignoreCancelled = true)
  void onTransform(EntityTransformEvent event) {
    if (mobs.find(event.getEntity()) != null) event.setCancelled(true);
  }

  /** Daylight does nothing to them; a player's fire does. */
  @EventHandler(ignoreCancelled = true)
  void onBurn(EntityCombustEvent event) {
    if (event instanceof EntityCombustByEntityEvent) return;
    if (mobs.find(event.getEntity()) != null) event.setCancelled(true);
  }
}
