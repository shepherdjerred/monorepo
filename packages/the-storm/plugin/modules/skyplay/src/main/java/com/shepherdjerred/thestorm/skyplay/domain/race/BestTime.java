package com.shepherdjerred.thestorm.skyplay.domain.race;

import java.time.Duration;
import java.time.Instant;
import java.util.Locale;
import java.util.UUID;

/** A player's fastest race on a course, and when they flew it. */
public record BestTime(UUID player, String course, Duration time, Instant at) {

  public BestTime {
    if (!time.isPositive()) {
      throw new IllegalArgumentException("a race takes time");
    }
  }

  /** Such as {@code 1:02.345}. */
  public static String text(Duration time) {
    return String.format(
        Locale.ROOT, "%d:%02d.%03d", time.toMinutes(), time.toSecondsPart(), time.toMillisPart());
  }
}
