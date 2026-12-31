package com.shepherdjerred.thestorm.core.counters;

/**
 * Every gameplay total the server keeps for storm-stats. To count something new, add a constant
 * here: the ingest contract takes any key of this shape, so it does not change. A key is stored
 * forever, so never rename or reuse one.
 */
public enum GameCounter {
  /** Launch tower flights that left the pad, by tower. */
  LAUNCH_TOWER_FLIGHTS("launch_tower_flights", 32);

  private final String key;
  private final int maxSubkeys;

  GameCounter(String key, int maxSubkeys) {
    this.key = key;
    this.maxSubkeys = maxSubkeys;
  }

  /** The stored and exported name. */
  public String key() {
    return key;
  }

  /**
   * How many different subkeys are ever stored. Counts for any further ones are kept under {@link
   * GameCounters#OTHER}.
   */
  public int maxSubkeys() {
    return maxSubkeys;
  }
}
