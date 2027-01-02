package com.shepherdjerred.thestorm.skygear.adapter.paper;

import org.bukkit.block.Crafter;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.block.CrafterCraftEvent;
import org.bukkit.event.inventory.PrepareAnvilEvent;
import org.bukkit.event.inventory.PrepareItemCraftEvent;
import org.bukkit.inventory.Inventory;

/** Keeps custom items out of vanilla recipes and anvils, so nobody loses or disguises one. */
final class ItemGuard implements Listener {

  private final GearItems items;

  ItemGuard(GearItems items) {
    this.items = items;
  }

  @EventHandler
  void onPrepareCraft(PrepareItemCraftEvent event) {
    if (holdsGear(event.getInventory())) {
      event.getInventory().setResult(null);
    }
  }

  @EventHandler(ignoreCancelled = true)
  void onCrafter(CrafterCraftEvent event) {
    if (event.getBlock().getState() instanceof Crafter crafter
        && holdsGear(crafter.getInventory())) {
      event.setCancelled(true);
    }
  }

  @EventHandler
  void onPrepareAnvil(PrepareAnvilEvent event) {
    if (holdsGear(event.getInventory())) {
      event.setResult(null);
    }
  }

  private boolean holdsGear(Inventory inventory) {
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      if (items.read(inventory.getItem(slot)).isPresent()) {
        return true;
      }
    }
    return false;
  }
}
