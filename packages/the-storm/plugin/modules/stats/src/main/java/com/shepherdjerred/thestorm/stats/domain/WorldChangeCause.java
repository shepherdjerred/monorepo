package com.shepherdjerred.thestorm.stats.domain;

import java.util.Locale;

/**
 * How a player changed worlds, in {@code ingest-v1.json} ({@code worldChangeCauses}): Paper's
 * teleport cause, a respawn, or {@code unknown} when the server reported no teleport for the
 * change.
 */
public enum WorldChangeCause {
  NETHER_PORTAL,
  END_PORTAL,
  END_GATEWAY,
  ENDER_PEARL,
  COMMAND,
  PLUGIN,
  SPECTATE,
  DISMOUNT,
  EXIT_BED,
  CONSUMABLE_EFFECT,
  RESPAWN,
  UNKNOWN;

  public String wire() {
    return name().toLowerCase(Locale.ROOT);
  }
}
