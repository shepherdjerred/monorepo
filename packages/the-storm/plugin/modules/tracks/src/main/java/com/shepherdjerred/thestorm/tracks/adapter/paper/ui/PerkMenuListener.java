package com.shepherdjerred.thestorm.tracks.adapter.paper.ui;

import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;

/**
 * Keeps items in place in the {@code /perks} menu and hands clicks in its top inventory to {@link
 * PerkMenus}.
 */
public final class PerkMenuListener implements Listener {

  private final PerkMenus menus;

  public PerkMenuListener(PerkMenus menus) {
    this.menus = menus;
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onClick(InventoryClickEvent event) {
    var top = event.getView().getTopInventory();
    if (!(top.getHolder() instanceof PerkMenuHolder holder)) {
      return;
    }
    event.setCancelled(true);
    var slot = event.getRawSlot();
    if (slot >= 0 && slot < top.getSize() && event.getWhoClicked() instanceof Player player) {
      menus.click(player, holder, slot);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onDrag(InventoryDragEvent event) {
    if (event.getView().getTopInventory().getHolder() instanceof PerkMenuHolder) {
      event.setCancelled(true);
    }
  }
}
