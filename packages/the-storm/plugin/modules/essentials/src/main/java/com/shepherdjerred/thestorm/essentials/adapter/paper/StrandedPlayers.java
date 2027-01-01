package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.essentials.adapter.files.SavedRespawn;
import com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations;
import io.papermc.paper.event.player.AsyncPlayerSpawnLocationEvent;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;

/**
 * Sends players to the server's spawn when the world they logged out in is gone. Paper puts them in
 * the main world instead, at the coordinates they had in the other one, which may be inside rock or
 * high in the air.
 */
final class StrandedPlayers implements Listener {
  private final Server server;
  private final RuntimeDestinations destinations;
  private final Map<UUID, UUID> lastWorlds = new ConcurrentHashMap<>();

  StrandedPlayers(
      Server server, RuntimeDestinations destinations, CompletableFuture<SavedRespawn.Scan> saved) {
    this.server = server;
    this.destinations = destinations;
    // Player files are read while the other modules still start, before the first login. The bed
    // backfill reports a failed scan; nobody is known to be stranded then.
    var _ = saved.thenAccept(scan -> lastWorlds.putAll(scan.worlds()));
  }

  /** Runs off the main thread. */
  @EventHandler(priority = EventPriority.LOW)
  void login(AsyncPlayerSpawnLocationEvent event) {
    var player = event.getConnection().getProfile().getId();
    if (player != null) elsewhere(player).ifPresent(event::setSpawnLocation);
  }

  /** Where {@code player} must start instead; empty when their world is loaded or unknown. */
  Optional<Location> elsewhere(UUID player) {
    // The file is only right about the first login; the server saves it again at the next logout.
    var world = lastWorlds.remove(player);
    if (world == null || server.getWorld(world) != null) return Optional.empty();
    return Positions.toLocation(server, destinations.spawn());
  }
}
