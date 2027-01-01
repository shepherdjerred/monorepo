package com.shepherdjerred.thestorm.creative.app;

import org.bukkit.Location;
import org.bukkit.entity.Player;

/** Enters the sealed creative world through its inventory-preserving visit flow. */
public interface CreativeEntry {
  /**
   * Starts a visit, or reports the reason the player cannot enter. Calls arrived only after a
   * successful crossing on the main thread.
   */
  void enter(Player player, Runnable arrived);

  /** The creative entry location, for pre-entry checks by a travel integration. */
  Location destination();
}
