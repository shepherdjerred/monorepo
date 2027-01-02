package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.core.world.WorldEntry;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.kyori.adventure.text.Component;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerCommandSendEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Who knows about the races: players who may enter the races' world now. To everyone else {@code
 * /race} does not exist, and it appears on its own once they may. Safe from any thread, because the
 * server works out a player's commands off the main thread.
 */
final class RaceAccess implements Listener {

  private final WorldEntry entry;
  private final String world;
  private final Races races;
  private final Map<UUID, Boolean> shown = new ConcurrentHashMap<>();

  RaceAccess(WorldEntry entry, String world, Races races) {
    this.entry = entry;
    this.world = world;
    this.races = races;
  }

  /** Why {@code player} may not race, or empty. */
  static Optional<Component> refusal(WorldEntry entry, Player player, String world) {
    return entry.refusal(player.getName(), world).map(WorldEntry.Refusal::message);
  }

  /** Whether {@code player} has the command; a racer always has the way out. */
  boolean has(Player player) {
    return refusal(entry, player, world).isEmpty() || races.racer(player.getUniqueId()).isPresent();
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onCommandsSent(PlayerCommandSendEvent event) {
    shown.put(event.getPlayer().getUniqueId(), event.getCommands().contains(RaceCommand.NAME));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    shown.remove(event.getPlayer().getUniqueId());
  }

  /** Sends the commands again to everyone for whom the races opened or closed. */
  void refresh(Server server) {
    for (var player : server.getOnlinePlayers()) {
      var had = shown.get(player.getUniqueId());
      if (had != null && had != has(player)) {
        player.updateCommands();
      }
    }
  }
}
