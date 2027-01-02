package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.duel.DuelTally.Action;
import io.papermc.paper.event.entity.EntityPushedByEntityAttackEvent;
import io.papermc.paper.event.player.PlayerShieldDisableEvent;
import java.util.Locale;
import java.util.Optional;
import org.bukkit.Material;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.EnderPearl;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.ThrownExpBottle;
import org.bukkit.entity.ThrownPotion;
import org.bukkit.entity.WindCharge;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.event.entity.EntityResurrectEvent;
import org.bukkit.event.entity.PotionSplashEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.player.PlayerItemBreakEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerItemDamageEvent;
import org.bukkit.event.player.PlayerItemMendEvent;
import org.bukkit.event.player.PlayerTeleportEvent;

/** Observe successful events only. The combat guard supplies the intercepted lethal blow. */
final class DuelMetrics implements Listener {
  private final DuelMatches matches;

  DuelMetrics(DuelMatches matches) {
    this.matches = matches;
  }

  private Optional<Duels> match(Entity actor) {
    var id = actor.getUniqueId();
    return matches.forPlayer(id).filter(duel -> duel.fighting(id));
  }

  private void count(Entity actor, String key, int amount) {
    match(actor).ifPresent(d -> d.stats().count(actor.getUniqueId(), key, amount));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDamage(EntityDamageEvent event) {
    if (event.getEntity() instanceof Player victim)
      match(victim).ifPresent(d -> damage(d, victim, event));
  }

  static void damage(Duels d, Player victim, EntityDamageEvent event) {
    var target = victim.getUniqueId();
    var stats = d.stats();
    var source = event.getDamageSource();
    var damage = Math.min(victim.getHealth(), Math.max(0, event.getFinalDamage()));
    var at = d.site().point(Places.at(victim));
    var direct = source.getDirectEntity();
    var owner = source.getCausingEntity();
    if (!(owner instanceof Player attacker) || !d.fighting(attacker.getUniqueId())) {
      stats.count(target, "damageTaken", damage);
      return;
    }
    var id = attacker.getUniqueId();
    var weapon =
        attacker.getInventory().getItemInMainHand().getType().name().toLowerCase(Locale.ROOT);
    var kind =
        switch (event.getCause()) {
          case MAGIC, POISON ->
              direct instanceof ThrownPotion || direct instanceof org.bukkit.entity.AreaEffectCloud
                  ? "potion"
                  : "spell";
          case PROJECTILE -> "ranged";
          default -> "melee";
        };
    if (direct instanceof Projectile shot) weapon = shot.getType().name().toLowerCase(Locale.ROOT);
    if (direct instanceof AbstractArrow arrow && d.shots().owns(arrow)) {
      stats.count(id, "arrowsHit", 1);
      var origin = arrow.getOrigin();
      if (origin != null && victim.getWorld().equals(origin.getWorld()))
        stats.best(id, "longestHit", origin.distance(Places.at(victim)));
    }
    if (event instanceof EntityDamageByEntityEvent attack && attack.isCritical())
      stats.count(id, "crits", 1);
    stats.hit(id, target, new Action(kind, weapon, damage), at);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void shot(ProjectileLaunchEvent e) {
    var shot = e.getEntity();
    if (!(shot.getShooter() instanceof Player player)) return;
    matches
        .forShot(shot)
        .ifPresent(d -> {
          var metric =
              switch (shot) {
                case AbstractArrow _ -> "arrowsFired";
                case WindCharge _ -> "charges";
                case ThrownPotion _ -> "potionsThrown";
                case EnderPearl _ -> "pearls";
                case ThrownExpBottle _ -> "bottles";
                default -> "otherShots";
              };
          var id = player.getUniqueId();
          d.stats().count(id, metric, 1);
          d.stats()
              .event(
                  new Action("shot", shot.getType().name().toLowerCase(Locale.ROOT), 1),
                  id,
                  id,
                  d.site().point(Places.at(player)));
        });
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void splash(PotionSplashEvent e) {
    if (e.getPotion().getShooter() instanceof Player p)
      matches
          .forShot(e.getPotion())
          .ifPresent(d -> {
            if (e.getAffectedEntities().stream()
                .anyMatch(t -> d.fighting(t.getUniqueId()) && e.getIntensity(t) > 0))
              d.stats().count(p.getUniqueId(), "potionHits", 1);
          });
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void launch(EntityPushedByEntityAttackEvent e) {
    if (!(e.getEntity() instanceof Player p) || e.getKnockback().lengthSquared() == 0) return;
    var id = p.getUniqueId();
    match(p)
        .filter(d -> d.shots().windImpact(id, d, Places.at(p)))
        .ifPresent(d -> d.stats().count(id, "launches", 1));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void teleport(PlayerTeleportEvent e) {
    if (e.getCause() == PlayerTeleportEvent.TeleportCause.ENDER_PEARL)
      count(e.getPlayer(), "teleports", 1);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void heal(EntityRegainHealthEvent e) {
    if (!(e.getEntity() instanceof Player p)) return;
    match(p)
        .ifPresent(d -> {
          var max = p.getAttribute(Attribute.MAX_HEALTH);
          if (max == null) return;
          var amount = Math.min(e.getAmount(), max.getValue() - p.getHealth());
          if (amount <= 0) return;
          var id = p.getUniqueId();
          var regen =
              e.getRegainReason() == EntityRegainHealthEvent.RegainReason.REGEN
                  || e.getRegainReason() == EntityRegainHealthEvent.RegainReason.SATIATED;
          d.stats().count(id, "healing", amount);
          if (regen) d.stats().count(id, "regeneration", amount);
          d.stats()
              .event(
                  new Action("heal", e.getRegainReason().name(), amount),
                  id,
                  id,
                  d.site().point(Places.at(p)));
        });
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void consume(PlayerItemConsumeEvent e) {
    var p = e.getPlayer();
    match(p)
        .ifPresent(d -> {
          var type = e.getItem().getType();
          var id = p.getUniqueId();
          if (type.isEdible()) d.stats().count(id, "food", 1);
          if (type == Material.GOLDEN_APPLE || type == Material.ENCHANTED_GOLDEN_APPLE)
            d.stats().count(id, "goldenApples", 1);
          if (type == Material.POTION) d.stats().count(id, "potionsConsumed", 1);
          d.stats()
              .event(
                  new Action("use", type.name().toLowerCase(Locale.ROOT), 1),
                  id,
                  id,
                  d.site().point(Places.at(p)));
        });
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void disable(PlayerShieldDisableEvent e) {
    if (e.getDamager() instanceof Player player) count(player, "shieldDisables", 1);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void wear(PlayerItemDamageEvent e) {
    count(e.getPlayer(), "durability", e.getDamage());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void broken(PlayerItemBreakEvent e) {
    count(e.getPlayer(), "broken", 1);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void mend(PlayerItemMendEvent e) {
    count(e.getPlayer(), "repaired", e.getRepairAmount());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void totem(EntityResurrectEvent e) {
    if (e.getHand() != null) count(e.getEntity(), "totems", 1);
  }
}
