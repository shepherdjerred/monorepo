package com.shepherdjerred.thestorm.seasonal.domain;

/** When a doors activity lets a player open each door. */
public sealed interface DoorSchedule {

  /** Every door may be visited once a day, up to {@code visitsPerDay} doors a day. */
  record Daily(int visitsPerDay) implements DoorSchedule {
    public Daily {
      if (visitsPerDay < 1 || visitsPerDay > 64) {
        throw new IllegalArgumentException("visitsPerDay must be 1..64");
      }
    }
  }

  /** Door {@code i} (from 0) opens on day {@code i} of the event; each opens once per event. */
  record Advent() implements DoorSchedule {}
}
