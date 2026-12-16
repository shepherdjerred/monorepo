package com.shepherdjerred.thestorm.reset.adapter.paper;

import com.shepherdjerred.thestorm.reset.app.PendingResets;
import net.kyori.adventure.text.Component;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.AsyncPlayerPreLoginEvent;

/**
 * Keeps partially reset accounts offline until cleanup finishes. Paper applies the login result as
 * soon as this handler returns, so it decides from the in-memory markers instead of a storage
 * future that would complete too late.
 */
public final class ResetLoginGate implements Listener {

  private final PendingResets pending;

  public ResetLoginGate(PendingResets pending) {
    this.pending = pending;
  }

  @EventHandler
  public void onPreLogin(AsyncPlayerPreLoginEvent event) {
    switch (pending.admit(event.getUniqueId())) {
      case ALLOWED -> {}
      case RESETTING ->
          event.disallow(
              AsyncPlayerPreLoginEvent.Result.KICK_OTHER,
              Component.text("Your player reset is still finishing. Please try again shortly."));
      case UNAVAILABLE ->
          event.disallow(
              AsyncPlayerPreLoginEvent.Result.KICK_OTHER,
              Component.text("Player reset status is unavailable. Please try again shortly."));
    }
  }
}
