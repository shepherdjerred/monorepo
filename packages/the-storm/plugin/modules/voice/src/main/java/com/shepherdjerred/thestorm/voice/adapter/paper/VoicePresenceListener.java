package com.shepherdjerred.thestorm.voice.adapter.paper;

import com.shepherdjerred.thestorm.voice.app.VoiceCoordinator;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/** Keeps voice session tracking and social snapshots aligned with Bukkit join/quit events. */
public final class VoicePresenceListener implements Listener {

  private final VoiceCoordinator coordinator;
  private final VoiceContextSampler sampler;

  public VoicePresenceListener(VoiceCoordinator coordinator, VoiceContextSampler sampler) {
    this.coordinator = coordinator;
    this.sampler = sampler;
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    sampler.sample();
  }

  @EventHandler
  public void onQuit(PlayerQuitEvent event) {
    coordinator.onDisconnected(event.getPlayer().getUniqueId());
    sampler.sample();
  }
}
