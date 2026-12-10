package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.essentials.app.AfkTracker;
import com.shepherdjerred.thestorm.essentials.app.PlayerDirectory;
import com.shepherdjerred.thestorm.essentials.app.TpaDesk;
import com.shepherdjerred.thestorm.essentials.app.store.PlayerStore.KnownPlayer;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Joins and quits: remembers names, welcomes new players (spawn and the starter kit), and clears a
 * leaving player's AFK state, requests and pending teleport.
 *
 * <p>A player is new only if essentials has never seen them <em>and</em> the server has no record
 * of them, so players from the world as it was before essentials are not sent to spawn. Legacy (OG)
 * players get their own welcome back from the returning module instead of the generic line.
 */
final class SessionListener implements Listener {

  private final PaperRuntime runtime;
  private final PlayerDirectory players;
  private final Presence presence;
  private final Arrival arrival;

  /**
   * Per-player state to clear when a player leaves.
   *
   * @param afk away status
   * @param tpa teleport requests
   * @param flow pending teleports
   * @param safe last safe spots
   */
  record Presence(AfkTracker afk, TpaDesk tpa, TeleportFlow flow, SafeTracker safe) {}

  /**
   * How arriving players are welcomed.
   *
   * @param spawn where new players arrive
   * @param kits the kits, including the starter kit
   * @param placements new players waiting to be placed
   * @param welcomedElsewhere returning players another module welcomes back, who get no generic
   *     line from essentials
   */
  record Arrival(
      com.shepherdjerred.thestorm.essentials.domain.place.Position spawn,
      PlayerCommands.Kits kits,
      com.shepherdjerred.thestorm.essentials.app.NewcomerPlacements placements,
      Predicate<UUID> welcomedElsewhere) {}

  SessionListener(
      PaperRuntime runtime, PlayerDirectory players, Presence presence, Arrival arrival) {
    this.runtime = runtime;
    this.players = players;
    this.presence = presence;
    this.arrival = arrival;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    var player = event.getPlayer();
    presence.afk().joined(player.getUniqueId());
    arrival.kits().deliveries().deliver(player.getUniqueId());
    var playedBefore = player.hasPlayedBefore();
    var known = new KnownPlayer(player.getUniqueId(), player.getName(), runtime.time().instant());
    runtime.onMain(
        players.joined(
            known,
            playedBefore ? Optional.empty() : Optional.of(arrival.kits().settings().starter())),
        "recording a join",
        first -> {
          if (first
              && playedBefore
              && player.isOnline()
              && !arrival.welcomedElsewhere().test(player.getUniqueId())) {
            Say.info(
                player,
                Say.HOMES,
                "Welcome back! Use /homes to find your homes, /home to return, /town to check your town, or /rtp to explore somewhere new.");
          }
          if (first && !playedBefore && player.isOnline()) {
            welcome(player);
          }
        });
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    var id = event.getPlayer().getUniqueId();
    presence.afk().left(id);
    presence.tpa().forget(id);
    presence.flow().left(id);
    presence.safe().forget(id);
    arrival.kits().deliveries().quit(id);
    arrival.placements().left(id);
  }

  private void welcome(Player player) {
    arrival.kits().deliveries().deliver(player.getUniqueId());
    var spawn = Positions.toLocation(runtime.server(), arrival.spawn());
    if (spawn.isEmpty()) {
      arrival.placements().ready(player);
      return;
    }
    runtime.onMain(
        player.teleportAsync(spawn.orElseThrow()),
        "sending a new player to spawn",
        moved -> arrival.placements().ready(player),
        failed -> arrival.placements().ready(player));
  }
}
