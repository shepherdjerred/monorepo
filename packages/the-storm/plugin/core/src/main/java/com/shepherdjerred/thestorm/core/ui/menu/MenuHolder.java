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
  private final java.util.UUID viewer;
  private boolean queued;
  private @Nullable Inventory inventory;

  MenuHolder(java.util.UUID viewer, Map<Integer, MenuButton> buttons) {
    this.viewer = viewer;
    this.buttons = Map.copyOf(buttons);
  }

  void bind(Inventory bound) {
    if (inventory != null) {
      throw new IllegalStateException("menu inventory already bound");
    }
    inventory = bound;
  }

  /** One outstanding action per open view, including repeated packets in the same tick. */
  boolean reserve(Player player, int slot) {
    var button = buttons.get(slot);
    if (queued
        || !viewer.equals(player.getUniqueId())
        || button == null
        || button.action().isEmpty()) return false;
    queued = true;
    return true;
  }

  /** Runs the button at {@code slot}, if it has an action. */
  void click(Player player, int slot, ClickType click) {
    var button = buttons.get(slot);
    queued = false;
    if (button != null && viewer.equals(player.getUniqueId())) {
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
