package com.shepherdjerred.thestorm.skylands.domain;

import java.util.Arrays;

/**
 * The world formats this build knows, as skylands.json and the image's pre-start guard name them.
 */
public enum SkylandsFormat {
  /** Shelves grown from the classic Beta density. It was never reset. */
  LAYERED("layered-v1", 0, 0),
  /** Islands planned around sites and a main road. */
  ISLES("isles-v1", 1, Integer.MAX_VALUE);

  private final String id;
  private final int firstReset;
  private final int lastReset;

  SkylandsFormat(String id, int firstReset, int lastReset) {
    this.id = id;
    this.firstReset = firstReset;
    this.lastReset = lastReset;
  }

  public String id() {
    return id;
  }

  /** Whether this format has a world numbered {@code reset}. */
  boolean allows(int reset) {
    return reset >= firstReset && reset <= lastReset;
  }

  static SkylandsFormat of(String id) {
    return Arrays.stream(values())
        .filter(format -> format.id.equals(id))
        .findFirst()
        .orElseThrow(() -> new IllegalArgumentException("unknown Skylands format: " + id));
  }
}
