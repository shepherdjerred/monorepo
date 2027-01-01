package com.shepherdjerred.thestorm.arena.adapter.paper;

import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.InventoryView;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;

/** Only personal equipment slots are available during a duel. */
final class DuelInventory {
  private DuelInventory() {}

  static boolean slot(InventoryView view, int raw) {
    if (raw < 0 || raw >= view.countSlots() || view.getType() != InventoryType.CRAFTING) {
      return false;
    }
    return switch (view.getSlotType(raw)) {
      case ARMOR, CONTAINER, QUICKBAR -> true;
      default -> false;
    };
  }

  static boolean unsafe(InventoryAction action) {
    return switch (action) {
      case DROP_ALL_CURSOR,
          DROP_ALL_SLOT,
          DROP_ONE_CURSOR,
          DROP_ONE_SLOT,
          CLONE_STACK,
          PICKUP_FROM_BUNDLE,
          PICKUP_ALL_INTO_BUNDLE,
          PICKUP_SOME_INTO_BUNDLE,
          PLACE_FROM_BUNDLE,
          PLACE_ALL_INTO_BUNDLE,
          PLACE_SOME_INTO_BUNDLE,
          UNKNOWN ->
          true;
      default -> false;
    };
  }

  static boolean harmful(PotionEffect effect) {
    return effect.getType().getEffectCategory() == PotionEffectType.Category.HARMFUL;
  }
}
