package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.destroystokyo.paper.event.player.PlayerPickupExperienceEvent;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import org.bukkit.Material;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.Trident;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.AreaEffectCloudApplyEvent;
import org.bukkit.event.entity.EntityCombustByEntityEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityMountEvent;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.event.entity.ItemSpawnEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.entity.PotionSplashEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerItemDamageEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerPickupArrowEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.jspecify.annotations.Nullable;

/** The court is in a survival world. Restrict only the match, including the saving window. */
final class DuelListener implements Listener {
  private final DuelMatches duels;
  private final Snapshots snapshots;

  DuelListener(DuelMatches duels, Snapshots snapshots) {
    this.duels = duels;
    this.snapshots = snapshots;
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void quit(PlayerQuitEvent event) {
    duels.withdraw(event.getPlayer().getUniqueId());
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void teleport(PlayerTeleportEvent event) {
    var id = event.getPlayer().getUniqueId();
    var match = duels.forPlayer(id);
    if (match.filter(d -> d.entering(id, event.getTo())).isPresent()) return;
    if (duels.runningAt(event.getTo())
        || (match.filter(Duels::running).isPresent() && !snapshots.restoring(id))) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void move(PlayerMoveEvent event) {
    if (!duels.running() || !event.hasChangedPosition()) return;
    var id = event.getPlayer().getUniqueId();
    var match = duels.forPlayer(id).filter(Duels::running);
    if (match.isPresent()) {
      var court = match.orElseThrow();
      if (!court.fighting(id) || !court.runningAt(event.getTo())) event.setCancelled(true);
    } else if (duels.runningAt(event.getTo()) && !duels.runningAt(event.getFrom())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void mount(EntityMountEvent event) {
    if (duels.active(event.getEntity().getUniqueId())
        || duels.active(event.getMount().getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void command(PlayerCommandPreprocessEvent event) {
    if (!duels.active(event.getPlayer().getUniqueId())) return;
    var command = event.getMessage().strip().toLowerCase(java.util.Locale.ROOT);
    if (command.startsWith("/")) command = command.substring(1);
    if (command.equals("duel leave")
        || command.equals("arena leave")
        || command.equals("duel status")) return;
    event.setCancelled(true);
    Texts.error(event.getPlayer(), ArenaCopy.duelLocked());
  }

  /** No crafting grid, bundles ejected into the world or external inventory transfers. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void click(InventoryClickEvent event) {
    var id = event.getWhoClicked().getUniqueId();
    if (!duels.active(id)) return;
    if (!duels.fighting(id)
        || event.getView().getType() != InventoryType.CRAFTING
        || event.getSlotType() == InventoryType.SlotType.CRAFTING
        || event.getSlotType() == InventoryType.SlotType.RESULT
        || event.getSlotType() == InventoryType.SlotType.OUTSIDE) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void drag(InventoryDragEvent event) {
    if (duels.active(event.getWhoClicked().getUniqueId())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void swap(PlayerSwapHandItemsEvent event) {
    var id = event.getPlayer().getUniqueId();
    if (duels.active(id) && !duels.fighting(id)) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void interact(PlayerInteractEvent event) {
    var id = event.getPlayer().getUniqueId();
    if (!duels.active(id)) return;
    event.setUseInteractedBlock(Event.Result.DENY);
    var item = event.getItem();
    if (!duels.fighting(id) || (item != null && !usable(item.getType()))) {
      event.setUseItemInHand(Event.Result.DENY);
    }
  }

  private static boolean usable(Material type) {
    if (type == Material.CHORUS_FRUIT) return false;
    return type.isEdible()
        || switch (type) {
          case BOW, CROSSBOW, SHIELD, PAPER, POTION, MILK_BUCKET, HONEY_BOTTLE -> true;
          default ->
              type.name().endsWith("_SWORD")
                  || type.name().endsWith("_AXE")
                  || type.name().endsWith("_SPEAR");
        };
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void consume(PlayerItemConsumeEvent event) {
    var id = event.getPlayer().getUniqueId();
    if (duels.active(id) && (!duels.fighting(id) || !usable(event.getItem().getType()))) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void experience(PlayerPickupExperienceEvent event) {
    if (duels.active(event.getPlayer().getUniqueId())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void interactAt(PlayerInteractAtEntityEvent event) {
    if (duels.active(event.getPlayer().getUniqueId())) event.setCancelled(true);
  }

  /** Before every snapshot is confirmed the player is still wearing their real equipment. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void wear(PlayerItemDamageEvent event) {
    var id = event.getPlayer().getUniqueId();
    if (duels.active(id) && !duels.fighting(id)) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void shoot(ProjectileLaunchEvent event) {
    var shot = event.getEntity();
    if (!(shot.getShooter() instanceof Player shooter) || !duels.active(shooter.getUniqueId()))
      return;
    var id = shooter.getUniqueId();
    if (!duels.fighting(id) || !(shot instanceof AbstractArrow arrow) || shot instanceof Trident) {
      event.setCancelled(true);
      return;
    }
    duels.forPlayer(id).orElseThrow().shots().launch(arrow, id);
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
          && (target == null || permitted(shot, target))) return;
      shot.remove();
      event.setCancelled(true);
    } else if (target != null && duels.active(target.getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void spawn(ItemSpawnEvent event) {
    if (duels.runningAt(event.getLocation())) event.setCancelled(true);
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
    var attacker = owner.getUniqueId();
    return duels
        .forPlayer(attacker)
        .filter(match -> match.canHit(attacker, victim))
        .filter(
            match -> !(source instanceof Projectile shot) || match.shots().firedBy(shot, attacker))
        .isPresent();
  }

  private static @Nullable Player responsible(Entity source) {
    if (source instanceof Player player) return player;
    if (source instanceof Projectile shot && shot.getShooter() instanceof Player player)
      return player;
    return null;
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void damage(EntityDamageEvent event) {
    if (!duels.running()) return;
    var target = event.getEntity();
    if (event instanceof EntityDamageByEntityEvent hit) {
      if (!permitted(hit.getDamager(), target)) event.setCancelled(true);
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
      duels.forPlayer(player.getUniqueId()).orElseThrow().defeat(player);
    }
  }

  /** Unavoidable death still drops nothing and follows the ordinary snapshot respawn path. */
  @EventHandler(priority = EventPriority.HIGHEST)
  void death(PlayerDeathEvent event) {
    var id = event.getPlayer().getUniqueId();
    if (duels.active(id) && snapshots.holds(id)) {
      event.getDrops().clear();
      event.setDroppedExp(0);
      event.setShouldDropExperience(false);
      event.setKeepInventory(false);
    }
    duels.withdraw(id);
  }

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

  @EventHandler(ignoreCancelled = true)
  void splash(PotionSplashEvent event) {
    if (!duels.running()) return;
    for (var target : event.getAffectedEntities()) {
      if (duels.active(target.getUniqueId())) event.setIntensity(target, 0);
    }
  }

  @EventHandler(ignoreCancelled = true)
  void cloud(AreaEffectCloudApplyEvent event) {
    if (duels.running()) event.getAffectedEntities().removeIf(e -> duels.active(e.getUniqueId()));
  }
}
