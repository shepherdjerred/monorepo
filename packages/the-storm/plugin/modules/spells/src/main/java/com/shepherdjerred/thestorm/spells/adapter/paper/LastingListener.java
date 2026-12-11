package com.shepherdjerred.thestorm.spells.adapter.paper;

import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Ends lasting spells with their holder: leaving ends everything a player cast or carries, dying
 * ends a creature's buffs and modifiers (and a player's zones, volleys and strides), and joining
 * strips any spell modifier a crash left behind.
 */
final class LastingListener implements Listener {

  private final Lasting lasting;

  LastingListener(Lasting lasting) {
    this.lasting = lasting;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    lasting.endFor(event.getPlayer());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onDeath(EntityDeathEvent event) {
    if (event.getEntity() instanceof Player player) {
      lasting.endFor(player);
    } else {
      lasting.endOn(event.getEntity());
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onJoin(PlayerJoinEvent event) {
    AttributeTimers.stripStale(event.getPlayer());
  }
}
