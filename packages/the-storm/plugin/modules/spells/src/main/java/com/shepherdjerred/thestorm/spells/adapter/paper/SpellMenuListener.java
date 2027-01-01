package com.shepherdjerred.thestorm.spells.adapter.paper;

import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;

/** Keeps every item in the {@code /spells} menu in place and routes clicks to {@link SpellMenu}. */
final class SpellMenuListener implements Listener {

  private final SpellMenu menu;

  SpellMenuListener(SpellMenu menu) {
    this.menu = menu;
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onClick(InventoryClickEvent event) {
    var top = event.getView().getTopInventory();
    if (!(top.getHolder() instanceof SpellMenuHolder holder)) {
      return;
    }
    event.setCancelled(true);
    var slot = event.getRawSlot();
    if (event.getClick() != org.bukkit.event.inventory.ClickType.LEFT
        && event.getClick() != org.bukkit.event.inventory.ClickType.RIGHT) return;
    if (slot < 0 || slot >= top.getSize()) {
      return;
    }
    if (event.getWhoClicked() instanceof Player player) {
      menu.click(player, holder, slot);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onDrag(InventoryDragEvent event) {
    if (event.getView().getTopInventory().getHolder() instanceof SpellMenuHolder) {
      event.setCancelled(true);
    }
  }
}
