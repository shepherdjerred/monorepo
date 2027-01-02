package com.shepherdjerred.thestorm.core.flight;

import java.util.UUID;
import org.bukkit.Server;

/** Narrow movement-check ownership during server-assisted travel; combat checks remain enabled. */
public interface FlightChecks {
  boolean ready(UUID player);

  /** Returns false if the player's movement-check session is no longer available. */
  boolean beginAssistance(UUID player);

  void endAssistance(UUID player);

  void stop();

  /**
   * The checks of the anti-cheat on {@code server}, or none when it is not installed. Each caller
   * keeps its own: one that pauses a check another already paused leaves it to the other.
   */
  static FlightChecks on(Server server) {
    return server.getPluginManager().getPlugin("GrimAC") == null
        ? absent()
        : new GrimFlightChecks();
  }

  static FlightChecks absent() {
    return new FlightChecks() {
      @Override
      public boolean ready(UUID player) {
        return true;
      }

      @Override
      public boolean beginAssistance(UUID player) {
        return true;
      }

      @Override
      public void endAssistance(UUID player) {}

      @Override
      public void stop() {}
    };
  }
}
