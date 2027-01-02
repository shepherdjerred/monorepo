package com.shepherdjerred.thestorm.arena.adapter.paper;

import io.papermc.paper.event.entity.EntityPushedByEntityAttackEvent;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.AreaEffectCloud;
import org.bukkit.entity.EnderPearl;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.ThrownExpBottle;
import org.bukkit.entity.ThrownPotion;
import org.bukkit.entity.Trident;
import org.bukkit.entity.WindCharge;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.AreaEffectCloudApplyEvent;
import org.bukkit.event.entity.EntityCombustByEntityEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.event.entity.ExpBottleEvent;
import org.bukkit.event.entity.LingeringPotionSplashEvent;
import org.bukkit.event.entity.PotionSplashEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.player.PlayerPickupArrowEvent;
import org.jspecify.annotations.Nullable;

/** Resolves combat and temporary projectiles within each duel. */
final class DuelCombatListener implements Listener {
  private final DuelMatches duels;

  DuelCombatListener(DuelMatches duels) {
    this.duels = duels;
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void shoot(ProjectileLaunchEvent event) {
    var shot = event.getEntity();
    if (!(shot.getShooter() instanceof Player shooter) || !duels.active(shooter.getUniqueId()))
      return;
    var id = shooter.getUniqueId();
    if (!duels.fighting(id) || !allowedShot(shot)) {
      event.setCancelled(true);
      return;
    }
    duels.forPlayer(id).orElseThrow().shots().launch(shot, id);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void pickup(PlayerPickupArrowEvent event) {
    if (duels.active(event.getPlayer().getUniqueId())
        || duels.forShot(event.getArrow()).isPresent()) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void impact(ProjectileHitEvent event) {
    var shot = event.getEntity();
    var target = event.getHitEntity();
    var match = duels.forShot(shot);
    if (match.isPresent()) {
      if (match.orElseThrow().runningAt(shot.getLocation())
          && (target == null
              || shot instanceof ThrownPotion
              || shot instanceof ThrownExpBottle
              || permitted(shot, target))) return;
      shot.remove();
      event.setCancelled(true);
    } else if (target != null && duels.active(target.getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void swing(PrePlayerAttackEntityEvent event) {
    if (!permitted(event.getPlayer(), event.getAttacked())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void combust(EntityCombustByEntityEvent event) {
    if (!permitted(event.getCombuster(), event.getEntity())) event.setCancelled(true);
  }

  private boolean permitted(Entity source, Entity target) {
    if (!duels.running()) return true;
    var owner = responsible(source);
    var victim = target.getUniqueId();
    if (!duels.active(victim) && (owner == null || !duels.active(owner.getUniqueId()))) return true;
    if (owner == null) return false;
    if (source instanceof WindCharge charge && owner.getUniqueId().equals(victim)) {
      return duels
          .forShot(charge)
          .filter(match -> match.fighting(victim) && match.runningAt(charge.getLocation()))
          .isPresent();
    }
    var attacker = owner.getUniqueId();
    return duels
        .forPlayer(attacker)
        .filter(match -> match.canHit(attacker, victim))
        .filter(match ->
            !(source instanceof Projectile || source instanceof AreaEffectCloud)
                || match.shots().firedBy(source, attacker))
        .isPresent();
  }

  private static @Nullable Player responsible(Entity source) {
    if (source instanceof Player player) return player;
    if (source instanceof AreaEffectCloud cloud && cloud.getSource() instanceof Player player)
      return player;
    if (source instanceof Projectile shot && shot.getShooter() instanceof Player player)
      return player;
    return null;
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void damage(EntityDamageEvent event) {
    if (!duels.running()) return;
    var target = event.getEntity();
    if (event instanceof EntityDamageByEntityEvent hit) {
      var direct = hit.getDamageSource().getDirectEntity();
      if (!permitted(direct == null ? hit.getDamager() : direct, target)) event.setCancelled(true);
    } else if (duels.active(target.getUniqueId()) && !duels.fighting(target.getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void lethal(EntityDamageEvent event) {
    if (event.getEntity() instanceof Player player
        && duels.fighting(player.getUniqueId())
        && event.getFinalDamage() >= player.getHealth()) {
      event.setCancelled(true);
      DuelMetrics.damage(duels.forPlayer(player.getUniqueId()).orElseThrow(), player, event);
      var killer = event.getDamageSource().getCausingEntity();
      duels
          .forPlayer(player.getUniqueId())
          .orElseThrow()
          .defeat(player, killer instanceof Player attacker ? attacker : null);
    }
  }

  /** Unavoidable death still drops nothing and follows the ordinary snapshot respawn path. */
  @EventHandler(ignoreCancelled = true)
  void heal(EntityRegainHealthEvent event) {
    var match = duels.forPlayer(event.getEntity().getUniqueId()).filter(Duels::running);
    if (match.isEmpty()) return;
    var reason = event.getRegainReason();
    if ((reason == EntityRegainHealthEvent.RegainReason.SATIATED
            || reason == EntityRegainHealthEvent.RegainReason.REGEN)
        && !match.orElseThrow().current().orElseThrow().rules().regeneration())
      event.setCancelled(true);
  }

  private static boolean allowedShot(Projectile shot) {
    return (shot instanceof AbstractArrow && !(shot instanceof Trident))
        || shot instanceof EnderPearl
        || shot instanceof WindCharge
        || shot instanceof ThrownPotion
        || shot instanceof ThrownExpBottle;
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void chargePush(EntityPushedByEntityAttackEvent event) {
    if (event.getCause() == io.papermc.paper.event.entity.EntityKnockbackEvent.Cause.EXPLOSION
        && event.getPushedBy() instanceof Player shooter
        && event.getEntity() instanceof Player victim
        && (duels.active(shooter.getUniqueId()) || duels.active(victim.getUniqueId()))) {
      var id = shooter.getUniqueId();
      if (duels
          .forPlayer(id)
          .filter(match ->
              match.fighting(id)
                  && (shooter.equals(victim) || match.canHit(id, victim.getUniqueId()))
                  && match.shots().windImpact(id, match, Places.at(victim)))
          .isEmpty()) event.setCancelled(true);
      return;
    }
    if (event.getPushedBy() instanceof WindCharge charge && !permitted(charge, event.getEntity()))
      event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void chargeBlocks(EntityExplodeEvent event) {
    if (event.getEntity() instanceof WindCharge charge && duels.forShot(charge).isPresent()) {
      event.blockList().clear();
    }
  }

  @EventHandler(priority = EventPriority.HIGHEST)
  void bottle(ExpBottleEvent event) {
    var shot = event.getEntity();
    duels
        .forShot(shot)
        .ifPresent(match -> {
          var xp = event.getExperience();
          event.setExperience(0);
          if (!event.isCancelled()
              && match.runningAt(shot.getLocation())
              && shot.getShooter() instanceof Player player
              && match.fighting(player.getUniqueId())) {
            player.giveExp(xp, true);
          }
        });
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void lingering(LingeringPotionSplashEvent event) {
    var shot = event.getEntity();
    duels
        .forShot(shot)
        .ifPresent(match -> {
          var owner = match.shots().owner(shot);
          if (owner != null && match.fighting(owner) && match.runningAt(shot.getLocation())) {
            match.shots().launch(event.getAreaEffectCloud(), owner);
          } else {
            event.setCancelled(true);
          }
        });
  }

  private boolean potionApplies(Entity source, Entity target, boolean harmful) {
    var match = duels.all().stream().filter(d -> d.shots().owns(source)).findFirst();
    var victim = target.getUniqueId();
    if (match.isEmpty()) return !duels.active(victim);
    var duel = match.orElseThrow();
    var caster = duel.shots().owner(source);
    return caster != null
        && duel.fighting(caster)
        && duel.fighting(victim)
        && duel.runningAt(source.getLocation())
        && duel.runningAt(target.getLocation())
        && (caster.equals(victim)
            || (harmful ? duel.canHit(caster, victim) : duel.allies(caster, victim)));
  }

  @EventHandler(ignoreCancelled = true)
  void splash(PotionSplashEvent event) {
    if (!duels.running()) return;
    var harmful = event.getPotion().getEffects().stream().anyMatch(DuelInventory::harmful);
    for (var target : event.getAffectedEntities()) {
      if (!potionApplies(event.getPotion(), target, harmful)) event.setIntensity(target, 0);
    }
  }

  @EventHandler(ignoreCancelled = true)
  void cloud(AreaEffectCloudApplyEvent event) {
    if (!duels.running()) return;
    var cloud = event.getEntity();
    var base = cloud.getBasePotionType();
    var harmful =
        (base != null && base.getPotionEffects().stream().anyMatch(DuelInventory::harmful))
            || cloud.getCustomEffects().stream().anyMatch(DuelInventory::harmful);
    event.getAffectedEntities().removeIf(target -> !potionApplies(cloud, target, harmful));
  }
}
