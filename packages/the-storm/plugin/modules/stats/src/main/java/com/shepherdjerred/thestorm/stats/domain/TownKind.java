package com.shepherdjerred.thestorm.stats.domain;

import java.util.Locale;

/** Canonical town kind buckets in {@code ingest-v1.json}. */
public enum TownKind {
  TOWN("town"),
  CAMP("camp"),
  HERITAGE("heritage");

  private final String wire;

  TownKind(String wire) {
    this.wire = wire;
  }

  public String wire() {
    return wire;
  }

  /** Normalizes a raw town kind string from storage or memory into a valid wire value. */
  public static TownKind normalize(String raw) {
    var lower = raw.strip().toLowerCase(Locale.ROOT);
    return switch (lower) {
      case "camp" -> CAMP;
      case "heritage" -> HERITAGE;
      default -> TOWN;
    };
  }
}
