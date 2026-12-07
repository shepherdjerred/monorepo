package com.shepherdjerred.thestorm.stats.domain;

/** Canonical Mob Arena run modes in {@code ingest-v1.json}. */
public enum ArenaRunMode {
  CLASSIC("classic"),
  SURVIVAL("survival");

  private final String wire;

  ArenaRunMode(String wire) {
    this.wire = wire;
  }

  public String wire() {
    return wire;
  }
}
