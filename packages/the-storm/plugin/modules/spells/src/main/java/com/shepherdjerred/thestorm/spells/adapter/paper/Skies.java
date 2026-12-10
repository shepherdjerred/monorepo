package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.cast.Timers;
import java.time.Duration;
import java.time.InstantSource;
import java.util.UUID;
import org.bukkit.Server;
import org.bukkit.WeatherType;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Personal weather (Tempest, Stormlord): rain falls for one player only, through {@link
 * Player#setPlayerWeather}; the world's weather never changes. A personal storm always ends with
 * the player's own weather reset: when it runs out, when they leave, die or change worlds, and at
 * shutdown. The server never saves a player's weather, so a crash leaves nothing behind. Two storms
 * on one player do not stack: the one that ends later holds. Main thread only.
 */
public final class Skies implements Listener {

  private final Timers<UUID> storms = new Timers<>();
  private final Server server;
  private final InstantSource time;

  Skies(Server server, InstantSource time) {
    this.server = server;
    this.time = time;
  }

  /** Rain falls on {@code player} alone for {@code lasts}, or longer if a storm already runs. */
  public void storm(Player player, Duration lasts) {
    var id = player.getUniqueId();
    var now = time.instant();
    if (storms.remaining(id, now).compareTo(lasts) < 0) {
      storms.start(id, lasts, now);
    }
    player.setPlayerWeather(WeatherType.DOWNFALL);
  }

  /** True while {@code player} has a personal storm. */
  public boolean storming(Player player) {
    return storms.running(player.getUniqueId(), time.instant());
  }

  /** Clears the skies of every storm that has run out. */
  void tick() {
    for (var id : storms.expire(time.instant())) {
      var player = server.getPlayer(id);
      if (player != null) {
        player.resetPlayerWeather();
      }
    }
  }

  /** Clears every personal storm, at shutdown. */
  void endAll() {
    for (var id : storms.keys()) {
      storms.stop(id, time.instant());
      var player = server.getPlayer(id);
      if (player != null) {
        player.resetPlayerWeather();
      }
    }
  }

  private void end(Player player) {
    if (storms.keys().contains(player.getUniqueId())) {
      storms.stop(player.getUniqueId(), time.instant());
      player.resetPlayerWeather();
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    end(event.getPlayer());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onWorldChange(PlayerChangedWorldEvent event) {
    end(event.getPlayer());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onDeath(PlayerDeathEvent event) {
    end(event.getPlayer());
  }
}
