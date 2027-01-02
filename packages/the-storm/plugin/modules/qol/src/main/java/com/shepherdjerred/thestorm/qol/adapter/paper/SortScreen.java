package com.shepherdjerred.thestorm.qol.adapter.paper;

import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.jspecify.annotations.Nullable;

/** Identifies the sort settings menu for click, drag and automatic sorting guards. */
final class SortScreen implements InventoryHolder {
  private @Nullable Inventory inventory;

  void attach(Inventory inventory) {
    this.inventory = inventory;
  }

  @Override
  public Inventory getInventory() {
    var screen = inventory;
    if (screen == null) {
      throw new IllegalStateException("the sorting screen has no inventory");
    }
    return screen;
  }
}
