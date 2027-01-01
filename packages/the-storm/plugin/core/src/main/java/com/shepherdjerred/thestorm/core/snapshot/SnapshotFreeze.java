package com.shepherdjerred.thestorm.core.snapshot;

import org.bukkit.entity.Entity;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityAirChangeEvent;
import org.bukkit.event.entity.EntityCombustEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.EntityPotionEffectEvent;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.event.entity.EntityResurrectEvent;
import org.bukkit.event.entity.EntityShootBowEvent;
import org.bukkit.event.entity.FoodLevelChangeEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.player.PlayerArmorStandManipulateEvent;
import org.bukkit.event.player.PlayerAttemptPickupItemEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerEditBookEvent;
import org.bukkit.event.player.PlayerExpChangeEvent;
import org.bukkit.event.player.PlayerFishEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerItemDamageEvent;
import org.bukkit.event.player.PlayerItemHeldEvent;
import org.bukkit.event.player.PlayerItemMendEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerPickupArrowEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.player.PlayerToggleFlightEvent;

/** Prevent native inventory and gameplay changes while the server commits a snapshot or receipt. */
public final class SnapshotFreeze implements Listener {

  private final PlayerSessions sessions;

  private SnapshotFreeze(PlayerSessions sessions) {
    this.sessions = sessions;
  }

  private boolean frozen(Entity entity) {
    return sessions.frozen(entity.getUniqueId());
  }

  public static void register(org.bukkit.plugin.Plugin plugin, PlayerSessions sessions) {
    var manager = plugin.getServer().getPluginManager();
    var freeze = new SnapshotFreeze(sessions);
    manager.registerEvents(freeze, plugin);
    manager.registerEvents(freeze.new WorldActions(), plugin);
  }

  final class WorldActions implements Listener {
    @EventHandler(priority = EventPriority.LOWEST)
    void onBlockBreak(BlockBreakEvent event) {
      if (frozen(event.getPlayer())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onBlockPlace(BlockPlaceEvent event) {
      if (frozen(event.getPlayer())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onEntityAirChange(EntityAirChangeEvent event) {
      if (frozen(event.getEntity())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onEntityCombust(EntityCombustEvent event) {
      if (frozen(event.getEntity())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onEntityDamage(EntityDamageEvent event) {
      if (frozen(event.getEntity())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onEntityDamageByEntity(EntityDamageByEntityEvent event) {
      if (frozen(event.getDamager())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onEntityPickupItem(EntityPickupItemEvent event) {
      if (frozen(event.getEntity())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onEntityPotionEffect(EntityPotionEffectEvent event) {
      if (frozen(event.getEntity())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onEntityRegainHealth(EntityRegainHealthEvent event) {
      if (frozen(event.getEntity())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onEntityResurrect(EntityResurrectEvent event) {
      if (frozen(event.getEntity())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onEntityShootBow(EntityShootBowEvent event) {
      if (frozen(event.getEntity())) event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    void onFoodLevelChange(FoodLevelChangeEvent event) {
      if (frozen(event.getEntity())) event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onInventoryClick(InventoryClickEvent event) {
    if (frozen(event.getWhoClicked())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onInventoryDrag(InventoryDragEvent event) {
    if (frozen(event.getWhoClicked())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onInventoryOpen(InventoryOpenEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerArmorStandManipulate(PlayerArmorStandManipulateEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerAttemptPickupItem(PlayerAttemptPickupItemEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerBucketEmpty(PlayerBucketEmptyEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerBucketFill(PlayerBucketFillEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerCommandPreprocess(PlayerCommandPreprocessEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerDropItem(PlayerDropItemEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerEditBook(PlayerEditBookEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerExpChange(PlayerExpChangeEvent event) {
    if (frozen(event.getPlayer())) event.setAmount(0);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerFish(PlayerFishEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerGameModeChange(PlayerGameModeChangeEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerInteract(PlayerInteractEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerInteractAtEntity(PlayerInteractAtEntityEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerInteractEntity(PlayerInteractEntityEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerItemConsume(PlayerItemConsumeEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerItemDamage(PlayerItemDamageEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerItemHeld(PlayerItemHeldEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerItemMend(PlayerItemMendEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerMove(PlayerMoveEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerPickupArrow(PlayerPickupArrowEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerSwapHandItems(PlayerSwapHandItemsEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerTeleport(PlayerTeleportEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onPlayerToggleFlight(PlayerToggleFlightEvent event) {
    if (frozen(event.getPlayer())) event.setCancelled(true);
  }
}
