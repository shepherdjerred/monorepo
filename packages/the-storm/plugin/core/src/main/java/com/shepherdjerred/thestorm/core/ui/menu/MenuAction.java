package com.shepherdjerred.thestorm.core.ui.menu;

import org.bukkit.entity.Player;
import org.bukkit.event.inventory.ClickType;

/** What a button does when clicked. Runs on the main thread. */
@FunctionalInterface
public interface MenuAction {
  void click(Player player, ClickType click);
}
