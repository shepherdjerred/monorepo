package com.shepherdjerred.thestorm.stats.domain;

import java.util.Locale;

/** Why a world change was unexpected, in {@code ingest-v1.json} ({@code worldChangeAnomalies}). */
public enum WorldChangeAnomaly {
  /** A Nether portal led to an overworld other than the one the player entered the Nether from. */
  NETHER_ORIGIN_MISMATCH,
  /** A Nether portal led to an overworld while no entry overworld was saved for the player. */
  NETHER_ORIGIN_MISSING,
  /** A survival overworld was reached from survival play without a sanctioned route. */
  UNSANCTIONED_ENTRY;

  public String wire() {
    return name().toLowerCase(Locale.ROOT);
  }
}
