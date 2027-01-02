package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import io.papermc.paper.event.player.AsyncPlayerSpawnLocationEvent;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;

/**
 * Starts new players at the newcomer spawn. They enter the world there, so nothing that happens
 * while they join can leave them at the world's own spawn: not a teleport refused while their kit
 * is being saved, and not a disconnect before one.
 */
final class NewcomerStart implements Listener {

  /** Farther than this from the spawn, a new player did not start there. */
  private static final double REACH = 16;

  private final Server server;
  private final ComponentLogger logger;
  private final Position spawn;

  NewcomerStart(Server server, ComponentLogger logger, Position spawn) {
    this.server = server;
    this.logger = logger;
    this.spawn = spawn;
  }

  /** Runs off the main thread, before the player enters a world. */
  @EventHandler(priority = EventPriority.LOW)
  void login(AsyncPlayerSpawnLocationEvent event) {
    if (!event.isNewPlayer()) return;
    Positions.toLocation(server, spawn).ifPresent(event::setSpawnLocation);
  }

  /** Whether a new player who joined at {@code at} is at the spawn; says so loudly if not. */
  boolean arrived(String player, Location at) {
    var there =
        Positions.toLocation(server, spawn)
            .filter(place -> place.getWorld().equals(at.getWorld()))
            .filter(place -> place.distance(at) <= REACH)
            .isPresent();
    if (!there) {
      logger.error("New player {} started at {} instead of the newcomer spawn", player, at);
    }
    return there;
  }
}
