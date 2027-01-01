package com.shepherdjerred.thestorm.core.ui.menu;

import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;

/**
 * Cancels every item movement while a shared menu is open, including shift-clicks and number keys
 * from the player's own inventory, and runs the clicked button.
 */
final class MenuListener implements Listener {

  private final Scheduler scheduler;

  MenuListener(Scheduler scheduler) {
    this.scheduler = scheduler;
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onClick(InventoryClickEvent event) {
    var top = event.getView().getTopInventory();
    if (!(top.getHolder() instanceof MenuHolder holder)) {
      return;
    }
    event.setCancelled(true);
    var slot = event.getRawSlot();
    if (slot < 0 || slot >= top.getSize()) {
      return;
    }
    var click = event.getClick();
    if (event.getWhoClicked() instanceof Player player
        && (click.isLeftClick() || click.isRightClick())
        && holder.reserve(player, slot)) {
      // Paper forbids opening or closing inventories during InventoryClickEvent.
      scheduler.runOnMainThread(() -> {
        if (player.isOnline() && top.equals(player.getOpenInventory().getTopInventory())) {
          holder.click(player, slot, click);
        }
      });
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onDrag(InventoryDragEvent event) {
    if (event.getView().getTopInventory().getHolder() instanceof MenuHolder) {
      event.setCancelled(true);
    }
  }
}
