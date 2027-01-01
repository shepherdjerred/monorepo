package com.shepherdjerred.thestorm.snd.adapter.paper;

import java.util.UUID;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.EntityPlaceEvent;
import org.bukkit.event.hanging.HangingPlaceEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerArmorStandManipulateEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/**
 * Keeps kit items in the match, the Bomb Fuse in slot 0 and the fallen's "Start new match" item in
 * its slot. A member opens only their own inventory and the owned match menus, drops nothing,
 * places nothing, picks up only kit items, and cannot move, swap or drop the fuse or that item.
 * Anyone outside who somehow holds a kit item loses it the moment they open, click, close or pick
 * it up.
 */
final class ItemGuard implements Listener {

  private final MatchRunner runner;
  private final Keys keys;

  private final Watchers watchers;

  ItemGuard(MatchRunner runner, Keys keys, Watchers watchers) {
    this.watchers = watchers;
    this.runner = runner;
    this.keys = keys;
  }

  /** Removes every kit item from {@code inventory}. */
  void sweep(Inventory inventory) {
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      var item = inventory.getItem(slot);
      if (item != null && keys.isKitItem(item)) {
        inventory.setItem(slot, null);
      }
    }
  }

  private boolean member(UUID player) {
    return runner.memberOf(player).isPresent() || watchers.watching(player);
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onDrop(PlayerDropItemEvent event) {
    if (member(event.getPlayer().getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onPickup(EntityPickupItemEvent event) {
    if (!(event.getEntity() instanceof Player player)) {
      return;
    }
    var kitItem = keys.isKitItem(event.getItem().getItemStack());
    if (member(player.getUniqueId())) {
      event.setCancelled(!kitItem || watchers.watching(player.getUniqueId()));
    } else if (kitItem) {
      event.setCancelled(true);
      event.getItem().remove();
    }
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onOpen(InventoryOpenEvent event) {
    var player = event.getPlayer();
    if (member(player.getUniqueId())) {
      var type = event.getInventory().getType();
      if (((type != InventoryType.PLAYER && type != InventoryType.CRAFTING)
              || !player.equals(event.getInventory().getHolder()))
          && !(event.getInventory().getHolder() instanceof KitMenu)
          && !(event.getInventory().getHolder() instanceof KitPurchaseMenu)
          && !(event.getInventory().getHolder() instanceof KitLayoutMenu)
          && !(event.getInventory().getHolder() instanceof SettingsMenu)
          && !(event.getInventory().getHolder() instanceof CheatsMenu)
          && !(event.getInventory().getHolder() instanceof CandidateMenu)
          && !(event.getInventory().getHolder() instanceof StreakMenu)
          && !TeleporterMenus.isMenu(event.getInventory().getHolder())
          && !(event.getInventory().getHolder() instanceof Spectating.Menu)) {
        event.setCancelled(true);
      }
      return;
    }
    sweep(player.getInventory());
    sweep(event.getInventory());
  }

  /** Members never move the fuse or the restart item; outsiders clicking a kit item lose it. */
  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onClick(InventoryClickEvent event) {
    var who = event.getWhoClicked();
    if (member(who.getUniqueId())) {
      if (touchesFuse(event) || touchesRestart(event)) {
        event.setCancelled(true);
      }
      return;
    }
    var current = event.getCurrentItem();
    if (current != null && keys.isKitItem(current)) {
      event.setCancelled(true);
      event.setCurrentItem(null);
    }
    if (keys.isKitItem(event.getCursor())) {
      event.setCancelled(true);
      event.getView().setCursor(ItemStack.empty());
    }
  }

  private boolean touchesFuse(InventoryClickEvent event) {
    var current = event.getCurrentItem();
    if (current != null && keys.isFuse(current)) {
      return true;
    }
    if (keys.isFuse(event.getCursor())) {
      return true;
    }
    if (event.getHotbarButton() == KitFactory.FUSE_SLOT) {
      return true;
    }
    var bottom = event.getView().getBottomInventory();
    return event.getClickedInventory() != null
        && event.getClickedInventory().equals(bottom)
        && event.getSlot() == KitFactory.FUSE_SLOT;
  }

  /** The restart item stays where it was given, as the fuse does, wherever it is clicked from. */
  private boolean touchesRestart(InventoryClickEvent event) {
    var current = event.getCurrentItem();
    if (current != null && keys.isRestart(current)) {
      return true;
    }
    if (keys.isRestart(event.getCursor())) {
      return true;
    }
    var button = event.getHotbarButton();
    if (button < 0) {
      return false;
    }
    var swapped = event.getView().getBottomInventory().getItem(button);
    return swapped != null && keys.isRestart(swapped);
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onDrag(InventoryDragEvent event) {
    if (!member(event.getWhoClicked().getUniqueId())) {
      return;
    }
    if (keys.isFuse(event.getOldCursor()) || keys.isRestart(event.getOldCursor())) {
      event.setCancelled(true);
      return;
    }
    var view = event.getView();
    for (var raw : event.getRawSlots()) {
      var inventory = view.getInventory(raw);
      if (inventory != null
          && inventory.equals(view.getBottomInventory())
          && view.convertSlot(raw) == KitFactory.FUSE_SLOT) {
        event.setCancelled(true);
        return;
      }
    }
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onSwapHands(PlayerSwapHandItemsEvent event) {
    if (!member(event.getPlayer().getUniqueId())) {
      return;
    }
    var main = event.getMainHandItem();
    var off = event.getOffHandItem();
    if ((main != null && (keys.isFuse(main) || keys.isRestart(main)))
        || (off != null && (keys.isFuse(off) || keys.isRestart(off)))) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onClose(InventoryCloseEvent event) {
    if (member(event.getPlayer().getUniqueId())) {
      return;
    }
    sweep(event.getPlayer().getInventory());
    sweep(event.getInventory());
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onArmorStand(PlayerArmorStandManipulateEvent event) {
    if (member(event.getPlayer().getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onHang(HangingPlaceEvent event) {
    var player = event.getPlayer();
    if (player != null && member(player.getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onPlaceEntity(EntityPlaceEvent event) {
    var player = event.getPlayer();
    if (player != null && member(player.getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onEmptyBucket(PlayerBucketEmptyEvent event) {
    if (member(event.getPlayer().getUniqueId())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
  void onFillBucket(PlayerBucketFillEvent event) {
    if (member(event.getPlayer().getUniqueId())) {
      event.setCancelled(true);
    }
  }
}
