package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.world.SpawnTown;
import com.shepherdjerred.thestorm.stats.app.StatsStore;
import com.shepherdjerred.thestorm.stats.domain.SpawnDeparture;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import org.bukkit.Server;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.slf4j.Logger;

/**
 * Records, once per player, when they first leave Spawn Town for survival play. Only online players
 * whose departure is not stored yet are inspected, so the periodic check is cheap once everyone
 * online has left.
 */
public final class SpawnDepartureTracker implements Listener {

  private final Server server;
  private final SpawnTown spawnTown;
  private final PlayerStateReader stateReader;
  private final StatsStore store;
  private final Executor mainThread;
  private final Logger logger;
  private final Set<UUID> awaiting = new HashSet<>();

  public record Dependencies(
      Server server,
      SpawnTown spawnTown,
      PlayerStateReader stateReader,
      StatsStore store,
      Executor mainThread,
      Logger logger) {}

  public SpawnDepartureTracker(Dependencies dependencies) {
    this.server = dependencies.server();
    this.spawnTown = dependencies.spawnTown();
    this.stateReader = dependencies.stateReader();
    this.store = dependencies.store();
    this.mainThread = dependencies.mainThread();
    this.logger = dependencies.logger();
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoin(PlayerJoinEvent event) {
    var _ = track(event.getPlayer());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onQuit(PlayerQuitEvent event) {
    awaiting.remove(event.getPlayer().getUniqueId());
  }

  /** Starts tracking every human already online, such as after a plugin reload. */
  public void trackOnline() {
    for (var player : server.getOnlinePlayers()) {
      var _ = track(player);
    }
  }

  /** Runs on the main thread every few seconds. */
  public void check() {
    var _ = checkAsync();
  }

  boolean awaitingDeparture(UUID playerUuid) {
    return awaiting.contains(playerUuid);
  }

  CompletableFuture<Void> track(Player player) {
    if (!Humans.isHuman(player)) {
      return CompletableFuture.completedFuture(null);
    }
    var uuid = player.getUniqueId();
    return store
        .beginJourney(uuid, stateReader.time().instant())
        .handleAsync(
            (journey, failure) -> {
              if (failure != null) {
                logger.warn("Could not start spawn departure tracking for {}", uuid, failure);
              } else if (journey.leftSpawnAt() == null && server.getPlayer(uuid) != null) {
                awaiting.add(uuid);
              }
              return null;
            },
            mainThread);
  }

  CompletableFuture<Void> checkAsync() {
    var recorded = new ArrayList<CompletableFuture<Void>>();
    var iterator = awaiting.iterator();
    while (iterator.hasNext()) {
      var uuid = iterator.next();
      var player = server.getPlayer(uuid);
      if (player == null) {
        iterator.remove();
        continue;
      }
      if (leftSpawn(player)) {
        iterator.remove();
        recorded.add(record(uuid));
      }
    }
    return CompletableFuture.allOf(recorded.toArray(CompletableFuture[]::new));
  }

  private boolean leftSpawn(Player player) {
    var location = player.getLocation();
    if (location == null) {
      // Not observable this tick (still loading in); the next check decides.
      return false;
    }
    return SpawnDeparture.leftSpawn(
        stateReader.worldOf(player),
        stateReader.modeOf(player, player.getGameMode()),
        spawnTown.contains(location));
  }

  private CompletableFuture<Void> record(UUID uuid) {
    return store
        .recordLeftSpawn(uuid, stateReader.time().instant())
        .handleAsync(
            (ignored, failure) -> {
              if (failure != null) {
                logger.warn("Could not record spawn departure for {}; retrying", uuid, failure);
                if (server.getPlayer(uuid) != null) {
                  awaiting.add(uuid);
                }
              }
              return null;
            },
            mainThread);
  }
}
