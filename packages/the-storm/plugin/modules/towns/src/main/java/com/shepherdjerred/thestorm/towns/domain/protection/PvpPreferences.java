package com.shepherdjerred.thestorm.towns.domain.protection;

import java.util.UUID;

/** Each player's own PvP switch (see {@code /pvp}). */
@FunctionalInterface
public interface PvpPreferences {

  /** All players have opted in. */
  PvpPreferences EVERYONE = player -> true;

  boolean pvpOn(UUID player);
}
