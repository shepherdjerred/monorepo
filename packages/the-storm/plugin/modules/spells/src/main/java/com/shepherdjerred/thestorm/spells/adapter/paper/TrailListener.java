package com.shepherdjerred.thestorm.spells.adapter.paper;

import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Forgets what follows a player when they go: their position trail when they leave or change world
 * (Echo never crosses worlds or sessions), and their following light when they leave.
 */
final class TrailListener implements Listener {

  private final SpellState state;

  TrailListener(SpellState state) {
    this.state = state;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    var player = event.getPlayer().getUniqueId();
    state.trails().clear(player);
    state.wisps().stop(player);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onWorldChange(PlayerChangedWorldEvent event) {
    state.trails().clear(event.getPlayer().getUniqueId());
  }
}
