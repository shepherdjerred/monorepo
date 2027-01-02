package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.destroystokyo.paper.event.player.PlayerPickupExperienceEvent;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import io.papermc.paper.event.entity.EntityMoveEvent;
import org.bukkit.Material;
import org.bukkit.entity.Mob;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.event.entity.EntityMountEvent;
import org.bukkit.event.entity.EntityTeleportEvent;
import org.bukkit.event.entity.ItemSpawnEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerItemDamageEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.world.EntitiesLoadEvent;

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
      if (court.viewing(id)) return; // SpectatorListener confines both kinds of camera.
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
    if (duels.watching(id)
        || !duels.active(id)
        || duels.forPlayer(id).filter(d -> d.viewing(id)).isPresent()) return;
    var command = event.getMessage().strip().toLowerCase(java.util.Locale.ROOT);
    if (command.startsWith("/")) command = command.substring(1);
    if (command.equals("duel leave")
        || command.equals("arena leave")
        || command.equals("duel status")) return;
    event.setCancelled(true);
    DuelTexts.error(event.getPlayer(), ArenaCopy.duelLocked());
  }

  /** No crafting grid, bundles ejected into the world or external inventory transfers. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void click(InventoryClickEvent event) {
    var id = event.getWhoClicked().getUniqueId();
    if (!duels.active(id)) return;
    if (!equipped(event.getWhoClicked())
        || !DuelInventory.slot(event.getView(), event.getRawSlot())
        || DuelInventory.unsafe(event.getAction())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void drag(InventoryDragEvent event) {
    var id = event.getWhoClicked().getUniqueId();
    if (duels.active(id)
        && (!equipped(event.getWhoClicked())
            || event.getRawSlots().stream()
                .anyMatch(slot -> !DuelInventory.slot(event.getView(), slot))))
      event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void swap(PlayerSwapHandItemsEvent event) {
    var id = event.getPlayer().getUniqueId();
    if (duels.active(id) && !equipped(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void interact(PlayerInteractEvent event) {
    var id = event.getPlayer().getUniqueId();
    if (!duels.active(id)) return;
    event.setUseInteractedBlock(Event.Result.DENY);
    var item = event.getItem();
    if (item != null
        && event.getAction().isRightClick()
        && equipped(event.getPlayer())
        && (SurvivalItems.armorSlot(item.getType()).isPresent()
            || (item.getType() == Material.WIND_CHARGE && duels.fighting(id)))) {
      // Right clicks on protected blocks normally suppress the item action as well.
      event.setUseItemInHand(Event.Result.ALLOW);
      return;
    }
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
  void spawn(ItemSpawnEvent event) {
    if (duels.runningAt(event.getLocation())) event.setCancelled(true);
  }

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

  private boolean equipped(org.bukkit.entity.HumanEntity player) {
    var id = player.getUniqueId();
    return duels
        .forPlayer(id)
        .filter(match -> !match.celebrating())
        .filter(match ->
            match.fighting(id)
                || (match.site().contains(player.getLocation())
                    && match.session(id).filter(session -> session.life() > 0).isPresent()
                    && match
                        .current()
                        .filter(game ->
                            game.phase()
                                == com.shepherdjerred.thestorm.arena.domain.duel.Duel.Phase
                                    .COUNTDOWN)
                        .isPresent()))
        .isPresent();
  }

  private boolean floorAt(org.bukkit.Location point) {
    return duels.all().stream().anyMatch(match -> match.site().contains(point));
  }

  @EventHandler
  void checkLoadedCourt(EntitiesLoadEvent event) {
    for (var entity : event.getEntities()) {
      if (DuelCourt.ambientEnemy(entity) && courtArea(entity.getLocation())) entity.remove();
    }
  }

  private boolean courtArea(org.bukkit.Location point) {
    return duels.all().stream().anyMatch(match -> match.site().viewingArea(point));
  }

  @EventHandler(ignoreCancelled = true)
  void preventMobTeleport(EntityTeleportEvent event) {
    var destination = event.getTo();
    if (event.getEntity() instanceof Mob
        && destination != null
        && !courtArea(event.getFrom())
        && courtArea(destination)) event.setCancelled(true);
  }

  @EventHandler(ignoreCancelled = true)
  void preventSpawn(CreatureSpawnEvent event) {
    if (courtArea(event.getLocation())
        && event.getEntity() instanceof Mob mob
        && !mob.hasMetadata("NPC")) event.setCancelled(true);
  }

  @EventHandler(ignoreCancelled = true)
  void preventWander(EntityMoveEvent event) {
    if (event.getEntity() instanceof Mob && !courtArea(event.getFrom()) && courtArea(event.getTo()))
      event.setCancelled(true);
  }
}
