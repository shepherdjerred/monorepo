package com.shepherdjerred.thestorm.seasonal.domain;

import java.time.LocalDate;
import java.time.temporal.ChronoUnit;

/**
 * One year's run of an event. {@code year} is the year it starts in, so a window that crosses New
 * Year keeps one identity (Winter Vigil 2026 runs from 2026-12-24 to 2027-01-01).
 */
public record Occurrence(String eventId, int year, LocalDate first, LocalDate last) {

  public Occurrence {
    if (last.isBefore(first)) {
      throw new IllegalArgumentException("an occurrence must not end before it starts");
    }
  }

  public boolean contains(LocalDate day) {
    return !day.isBefore(first) && !day.isAfter(last);
  }

  /** Days since the first day: 0 on the first day. */
  public int dayIndex(LocalDate day) {
    if (!contains(day)) {
      throw new IllegalArgumentException(day + " is outside " + eventId + " " + year);
    }
    return (int) ChronoUnit.DAYS.between(first, day);
  }

  /** How many days it runs, both ends included. */
  public int length() {
    return (int) ChronoUnit.DAYS.between(first, last) + 1;
  }

  /** Whether {@code day} is its final day. */
  public boolean isLastDay(LocalDate day) {
    return day.equals(last);
  }
}
