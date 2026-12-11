package com.shepherdjerred.thestorm.reset.domain;

import java.util.UUID;

/** Who is running {@code /reset}. */
public sealed interface ResetActor {

  /** The console, RCON or another sender that is not a player. */
  record NonPlayer() implements ResetActor {}

  /**
   * An in-game player.
   *
   * @param hasPermission whether the player holds the {@code thestorm.reset} permission
   */
  record Player(UUID id, boolean hasPermission) implements ResetActor {}
}
