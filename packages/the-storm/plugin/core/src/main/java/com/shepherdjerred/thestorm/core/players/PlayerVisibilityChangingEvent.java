package com.shepherdjerred.thestorm.core.players;

import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.HandlerList;
import org.jspecify.annotations.NullMarked;

/** Fired immediately before a player's staff vanish state changes on the main thread. */
@NullMarked
public final class PlayerVisibilityChangingEvent extends Event {
  private static final HandlerList HANDLERS = new HandlerList();

  private final Player player;

  public PlayerVisibilityChangingEvent(Player player) {
    this.player = player;
  }

  public Player player() {
    return player;
  }

  @Override
  public HandlerList getHandlers() {
    return HANDLERS;
  }

  public static HandlerList getHandlerList() {
    return HANDLERS;
  }
}
