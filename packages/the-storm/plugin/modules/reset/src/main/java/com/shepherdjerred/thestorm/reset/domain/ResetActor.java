package com.shepherdjerred.thestorm.reset.domain;

import java.util.UUID;

/** Who is running {@code /reset}. */
public sealed interface ResetActor {

  /** The console or RCON. */
  record NonPlayer() implements ResetActor {}

  /**
   * An in-game player.
   *
   * @param hasPermission whether the player holds the {@code thestorm.reset} permission
   */
  record Player(UUID id, boolean hasPermission) implements ResetActor {}
}
