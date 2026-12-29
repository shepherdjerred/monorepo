package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

final class LockInventory {
  private LockInventory() {}

  static boolean takesFrom(InventoryClickEvent event) {
    if (event.getClick() == ClickType.DOUBLE_CLICK) {
      return true;
    }
    var top = event.getView().getTopInventory();
    var clicked = event.getClickedInventory();
    if (clicked == null || !clicked.equals(top)) {
      return false;
    }
    return switch (event.getClick()) {
      case SHIFT_LEFT, SHIFT_RIGHT, DROP, CONTROL_DROP -> occupied(event.getCurrentItem());
      case NUMBER_KEY, SWAP_OFFHAND -> true;
      default -> occupied(event.getCurrentItem());
    };
  }

  static boolean putsInto(InventoryClickEvent event) {
    var top = event.getView().getTopInventory();
    var clicked = event.getClickedInventory();
    if (clicked == null) {
      return false;
    }
    if (clicked.equals(top)) {
      return switch (event.getClick()) {
        case NUMBER_KEY, SWAP_OFFHAND -> true;
        case SHIFT_LEFT, SHIFT_RIGHT, DROP, CONTROL_DROP, DOUBLE_CLICK -> false;
        default -> occupied(event.getCursor());
      };
    }
    return event.isShiftClick() && occupied(event.getCurrentItem());
  }

  static boolean occupied(@Nullable ItemStack stack) {
    return stack != null && !stack.getType().isAir();
  }

  static String refusal(LockAccess.Movement movement) {
    return switch (movement) {
      case PUT -> TownsCopy.lockMovementPutOnly();
      case TAKE -> TownsCopy.lockMovementTakeOnly();
      case LOOK, NONE -> TownsCopy.lockMovementDisplayOnly();
      case FULL -> TownsCopy.lockMovementOpen();
    };
  }
}
