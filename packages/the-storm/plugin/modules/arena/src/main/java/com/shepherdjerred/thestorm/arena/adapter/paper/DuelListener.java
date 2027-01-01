package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.destroystokyo.paper.event.player.PlayerPickupExperienceEvent;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import io.papermc.paper.event.entity.EntityMoveEvent;
import io.papermc.paper.event.entity.EntityPushedByEntityAttackEvent;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import org.bukkit.Material;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.AreaEffectCloud;
import org.bukkit.entity.EnderPearl;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.ThrownExpBottle;
import org.bukkit.entity.ThrownPotion;
import org.bukkit.entity.Trident;
import org.bukkit.entity.WindCharge;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.AreaEffectCloudApplyEvent;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.event.entity.EntityCombustByEntityEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.EntityMountEvent;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.event.entity.EntityTeleportEvent;
import org.bukkit.event.entity.ExpBottleEvent;
import org.bukkit.event.entity.ItemSpawnEvent;
import org.bukkit.event.entity.LingeringPotionSplashEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.entity.PotionSplashEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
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
import org.bukkit.event.world.EntitiesLoadEvent;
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
    if (duels.watching(id)
        || snapshots.restoring(id)
        || match.filter(d -> d.entering(id, event.getTo())).isPresent()) return;
    if (event.getCause() == PlayerTeleportEvent.TeleportCause.ENDER_PEARL
        && match
            .filter(d ->
                d.fighting(id)
                    && d.runningAt(event.getTo())
                    && event.getTo().clone().add(0, 1, 0).getBlock().isPassable()
                    && event.getTo().getBlock().isPassable())
            .isPresent()) return;
    if (floorAt(event.getTo()) || match.filter(Duels::running).isPresent()) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
  void move(PlayerMoveEvent event) {
    if (event instanceof PlayerTeleportEvent || !event.hasChangedPosition()) return;
    var id = event.getPlayer().getUniqueId();
    if (duels.watching(id)) return;
    var match = duels.forPlayer(id).filter(Duels::running);
    if (match.isPresent()) {
      var court = match.orElseThrow();
      if (!court.fighting(id) || !court.runningAt(event.getTo())) event.setCancelled(true);
    } else if (floorAt(event.getTo()) && !floorAt(event.getFrom())) {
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
    var id = event.getPlayer().getUniqueId();
    if (duels.watching(id) || !duels.active(id)) return;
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
    if (!equipped(id)
        || !DuelInventory.slot(event.getView(), event.getRawSlot())
        || DuelInventory.unsafe(event.getAction())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void drag(InventoryDragEvent event) {
    var id = event.getWhoClicked().getUniqueId();
    if (duels.active(id)
        && (!equipped(id)
            || event.getRawSlots().stream()
                .anyMatch(slot -> !DuelInventory.slot(event.getView(), slot))))
      event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void swap(PlayerSwapHandItemsEvent event) {
    var id = event.getPlayer().getUniqueId();
    if (duels.active(id) && !equipped(id)) event.setCancelled(true);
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
          case BOW,
              CROSSBOW,
              SHIELD,
              PAPER,
              POTION,
              MILK_BUCKET,
              HONEY_BOTTLE,
              SPLASH_POTION,
              LINGERING_POTION,
              ENDER_PEARL,
              WIND_CHARGE,
              EXPERIENCE_BOTTLE ->
              true;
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

  private boolean equipped(java.util.UUID id) {
    return duels.forPlayer(id).filter(match -> match.equipped(id)).isPresent();
  }

  private boolean floorAt(org.bukkit.Location point) {
    return duels.all().stream().anyMatch(match -> match.floorAt(point));
  }

  private static boolean allowedShot(Projectile shot) {
    return (shot instanceof AbstractArrow && !(shot instanceof Trident))
        || shot instanceof EnderPearl
        || shot instanceof WindCharge
        || shot instanceof ThrownPotion
        || shot instanceof ThrownExpBottle;
  }

  @EventHandler
  void checkLoadedCourt(EntitiesLoadEvent event) {
    for (var entity : event.getEntities()) {
      if (DuelCourt.ambientEnemy(entity) && courtArea(entity.getLocation())) entity.remove();
    }
  }

  private boolean courtArea(org.bukkit.Location point) {
    return duels.all().stream().anyMatch(match -> match.viewingArea(point));
  }

  @EventHandler(ignoreCancelled = true)
  void preventMobTeleport(EntityTeleportEvent event) {
    var destination = event.getTo();
    if (event.getEntity() instanceof Mob
        && destination != null
        && !floorAt(event.getFrom())
        && floorAt(destination)) event.setCancelled(true);
  }

  @EventHandler(ignoreCancelled = true)
  void preventSpawn(CreatureSpawnEvent event) {
    if (courtArea(event.getLocation())) event.setCancelled(true);
  }

  @EventHandler(ignoreCancelled = true)
  void preventWander(EntityMoveEvent event) {
    if (event.getEntity() instanceof Mob && !floorAt(event.getFrom()) && floorAt(event.getTo()))
      event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void chargePush(EntityPushedByEntityAttackEvent event) {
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
