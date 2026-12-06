package com.shepherdjerred.thestorm.stats.domain;

/** Canonical Storm Shard upgrade outcomes in {@code ingest-v1.json}. */
public enum ShardOutcome {
  UPGRADED("upgraded"),
  FAILED("failed"),
  SHATTERED("shattered");

  private final String wire;

  ShardOutcome(String wire) {
    this.wire = wire;
  }

  public String wire() {
    return wire;
  }
}
