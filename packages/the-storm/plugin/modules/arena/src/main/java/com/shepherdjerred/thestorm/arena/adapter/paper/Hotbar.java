package com.shepherdjerred.thestorm.arena.adapter.paper;

import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;

/** Puts items the player should use right away where they can reach them. */
final class Hotbar {

  private static final int SIZE = 9;

  private Hotbar() {}

  /**
   * Puts {@code item} in the first free hotbar slot. When the hotbar is full, the last slot that is
   * not in hand moves to the backpack to make room; a full inventory only stacks what it can.
   */
  static void give(PlayerInventory inventory, ItemStack item) {
    var free = inventory.firstEmpty();
    if (free < 0) {
      inventory.addItem(item);
      return;
    }
    if (free < SIZE) {
      inventory.setItem(free, item);
      return;
    }
    var slot = inventory.getHeldItemSlot() == SIZE - 1 ? SIZE - 2 : SIZE - 1;
    inventory.setItem(free, inventory.getItem(slot));
    inventory.setItem(slot, item);
  }
}
