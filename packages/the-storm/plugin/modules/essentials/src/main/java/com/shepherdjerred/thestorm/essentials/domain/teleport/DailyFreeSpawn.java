package com.shepherdjerred.thestorm.essentials.domain.teleport;

import java.time.DateTimeException;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;

/**
 * Daily free {@code /spawn} allowance and the time zone whose midnight resets it.
 *
 * @param perDay how many free {@code /spawn} arrivals each player receives per calendar day; zero
 *     disables the allowance
 * @param dailyResetZone the IANA time zone whose midnight resets the daily count, such as {@code
 *     America/Los_Angeles}
 */
public record DailyFreeSpawn(int perDay, String dailyResetZone) {

  /** No daily free {@code /spawn} trips. */
  public static final DailyFreeSpawn NONE = new DailyFreeSpawn(0, "UTC");

  public DailyFreeSpawn {
    if (perDay < 0) {
      throw new IllegalArgumentException("freeSpawn.perDay must not be negative: " + perDay);
    }
    try {
      ZoneId.of(dailyResetZone);
    } catch (DateTimeException e) {
      throw new IllegalArgumentException("dailyResetZone is not a time zone: " + dailyResetZone, e);
    }
  }

  public ZoneId zone() {
    return ZoneId.of(dailyResetZone);
  }

  /** Calendar day of {@code instant} in the configured reset time zone. */
  public LocalDate dayOf(Instant instant) {
    return LocalDate.ofInstant(instant, zone());
  }

  /** Time remaining from {@code now} until the next midnight in the configured reset time zone. */
  public Duration timeUntilReset(Instant now) {
    var zone = zone();
    var nextMidnight =
        ZonedDateTime.ofInstant(now, zone).toLocalDate().plusDays(1).atStartOfDay(zone).toInstant();
    return Duration.between(now, nextMidnight);
  }
}
