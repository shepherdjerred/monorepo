package com.shepherdjerred.thestorm.seasonal.domain;

import java.time.LocalDate;
import java.time.MonthDay;
import java.util.Optional;
import java.util.stream.IntStream;

/**
 * Inclusive month-day window; an end before a start wraps across New Year. February 29 is refused
 * as a boundary so every year has exactly one occurrence with the same first and last day.
 */
public record AnnualWindow(MonthDay start, MonthDay end) {

  private static final MonthDay LEAP_DAY = MonthDay.of(2, 29);

  public AnnualWindow {
    if (start.equals(LEAP_DAY) || end.equals(LEAP_DAY)) {
      throw new IllegalArgumentException("seasonal windows must not start or end on 02-29");
    }
  }

  /** The window written as {@code MM-dd} days. */
  public static AnnualWindow parse(String firstDay, String lastDay) {
    return new AnnualWindow(MonthDay.parse("--" + firstDay), MonthDay.parse("--" + lastDay));
  }

  public boolean wraps() {
    return start.compareTo(end) > 0;
  }

  public boolean contains(LocalDate day) {
    var current = MonthDay.from(day);
    if (!wraps()) {
      return current.compareTo(start) >= 0 && current.compareTo(end) <= 0;
    }
    return current.compareTo(start) >= 0 || current.compareTo(end) <= 0;
  }

  /** The occurrence that starts in {@code year}. */
  public Occurrence startingIn(String eventId, int year) {
    var first = start.atYear(year);
    var last = end.atYear(wraps() ? year + 1 : year);
    return new Occurrence(eventId, year, first, last);
  }

  /** The occurrence running on {@code day}, if any. */
  public Optional<Occurrence> containing(String eventId, LocalDate day) {
    if (!contains(day)) {
      return Optional.empty();
    }
    var startedLastYear = wraps() && MonthDay.from(day).compareTo(start) < 0;
    return Optional.of(startingIn(eventId, startedLastYear ? day.getYear() - 1 : day.getYear()));
  }

  /** The occurrence running on {@code day}, or else the next one to start after it. */
  public Occurrence currentOrNext(String eventId, LocalDate day) {
    var running = containing(eventId, day);
    if (running.isPresent()) {
      return running.orElseThrow();
    }
    var thisYear = startingIn(eventId, day.getYear());
    return thisYear.first().isAfter(day) ? thisYear : startingIn(eventId, day.getYear() + 1);
  }

  /** The most recent occurrence whose last day is before {@code day}. */
  public Occurrence latestEndedBefore(String eventId, LocalDate day) {
    var year = day.getYear();
    while (!startingIn(eventId, year).last().isBefore(day)) {
      year--;
    }
    return startingIn(eventId, year);
  }

  /** The fewest days an occurrence spans; a window over February is longer in leap years. */
  public int shortestLength() {
    return IntStream.rangeClosed(2025, 2028)
        .map(year -> startingIn("", year).length())
        .min()
        .orElseThrow();
  }
}
