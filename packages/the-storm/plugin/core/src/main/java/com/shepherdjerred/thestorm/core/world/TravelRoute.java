package com.shepherdjerred.thestorm.core.world;

import java.util.Locale;

/**
 * The plugin feature that moved a player, declared just before it teleports them. Paper reports
 * every plugin teleport with the same cause, so telemetry reads this to tell {@code /spawn} from a
 * Stargate. The wire ids are part of the storm-stats ingest contract ({@code travelRoutes}).
 */
public enum TravelRoute {
  SPAWN,
  HOME,
  TPA,
  BACK,
  WARP,
  RTP,
  TRAVEL_HUB,
  STARGATE;

  /** The lowercase wire id, for example {@code travel_hub}. */
  public String wire() {
    return name().toLowerCase(Locale.ROOT);
  }
}
