package com.shepherdjerred.thestorm.core.ui.menu;

import java.util.Map;
import org.bukkit.entity.Player;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.jspecify.annotations.Nullable;

/** The holder of every shared menu's inventory; {@link MenuListener} routes its clicks. */
public final class MenuHolder implements InventoryHolder {

  private final Map<Integer, MenuButton> buttons;
  private @Nullable Inventory inventory;

  MenuHolder(Map<Integer, MenuButton> buttons) {
    this.buttons = Map.copyOf(buttons);
  }

  void bind(Inventory bound) {
    if (inventory != null) {
      throw new IllegalStateException("menu inventory already bound");
    }
    inventory = bound;
  }

  /** Runs the button at {@code slot}, if it has an action. */
  void click(Player player, int slot, ClickType click) {
    var button = buttons.get(slot);
    if (button != null) {
      button.action().ifPresent(action -> action.click(player, click));
    }
  }

  @Override
  public Inventory getInventory() {
    var bound = inventory;
    if (bound == null) {
      throw new IllegalStateException("menu inventory not bound");
    }
    return bound;
  }
}
