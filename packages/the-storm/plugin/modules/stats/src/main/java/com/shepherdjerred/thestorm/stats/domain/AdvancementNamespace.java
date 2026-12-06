package com.shepherdjerred.thestorm.stats.domain;

/** Canonical advancement namespaces in {@code ingest-v1.json}. */
public enum AdvancementNamespace {
  THESTORM("thestorm"),
  MINECRAFT("minecraft");

  private final String wire;

  AdvancementNamespace(String wire) {
    this.wire = wire;
  }

  public String wire() {
    return wire;
  }
}
