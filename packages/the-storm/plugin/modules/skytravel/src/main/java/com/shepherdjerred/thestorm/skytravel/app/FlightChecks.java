package com.shepherdjerred.thestorm.skytravel.app;

import java.util.UUID;

/** Narrow movement-check ownership during server-assisted travel; combat checks remain enabled. */
public interface FlightChecks {
  boolean ready(UUID player);

  /** Returns false if the player's movement-check session is no longer available. */
  boolean beginAssistance(UUID player);

  void endAssistance(UUID player);

  void stop();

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
