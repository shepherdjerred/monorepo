package com.shepherdjerred.thestorm.discord.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.discord.app.HostPresenceService;
import org.bukkit.Statistic;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/** Feeds human join and quit events to {@link HostPresenceService}. */
public final class HostPresenceListener implements Listener {

  private static final long TICKS_PER_MINUTE = 20L * 60L;

  private final HostPresenceService service;

  public HostPresenceListener(HostPresenceService service) {
    this.service = service;
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) return;
    long playtimeMinutes = player.getStatistic(Statistic.PLAY_ONE_MINUTE) / TICKS_PER_MINUTE;
    service.onPlayerJoin(
        player.getUniqueId(), player.getName(), player.hasPlayedBefore(), playtimeMinutes);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onQuit(PlayerQuitEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) return;
    service.onPlayerQuit(player.getUniqueId(), player.getName());
  }
}
