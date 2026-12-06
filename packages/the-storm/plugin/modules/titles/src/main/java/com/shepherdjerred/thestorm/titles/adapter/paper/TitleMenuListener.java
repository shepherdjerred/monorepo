package com.shepherdjerred.thestorm.titles.adapter.paper;

import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;

/**
 * Cancels item movement in the Titles Chest GUI and dispatches valid clicks to {@link TitleMenu}.
 */
public final class TitleMenuListener implements Listener {

  private final TitleMenu menu;

  public TitleMenuListener(TitleMenu menu) {
    this.menu = menu;
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onInventoryClick(InventoryClickEvent event) {
    var top = event.getView().getTopInventory();
    if (!(top.getHolder() instanceof TitleMenuHolder holder)) {
      return;
    }
    event.setCancelled(true);
    int rawSlot = event.getRawSlot();
    if (rawSlot < 0 || rawSlot >= top.getSize()) {
      return;
    }
    if (event.getWhoClicked() instanceof Player player) {
      menu.handleClick(player, holder, rawSlot);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onInventoryDrag(InventoryDragEvent event) {
    if (event.getView().getTopInventory().getHolder() instanceof TitleMenuHolder) {
      event.setCancelled(true);
    }
  }
}
