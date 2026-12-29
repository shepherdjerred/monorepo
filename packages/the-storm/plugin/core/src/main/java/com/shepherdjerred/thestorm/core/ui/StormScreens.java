package com.shepherdjerred.thestorm.core.ui;

import org.bukkit.entity.Player;

/** Resolve from ModuleContext services when opening a screen, after modules have enabled. */
@FunctionalInterface
public interface StormScreens {

  /**
   * Show the player's preferred interface. Main thread only. Each view accepts one action from its
   * viewer. The callback must still revalidate its target, current permissions and cost.
   */
  void open(Player player, Screen screen);
}
