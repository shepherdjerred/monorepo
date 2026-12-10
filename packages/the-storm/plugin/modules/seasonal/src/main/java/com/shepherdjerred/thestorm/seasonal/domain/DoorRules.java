package com.shepherdjerred.thestorm.seasonal.domain;

import java.time.LocalDate;
import java.util.List;
import java.util.Set;
import java.util.random.RandomGenerator;

/** Whether a door may be opened, and what it gives. */
public final class DoorRules {

  /** The stored period for whole-event (advent) visits. */
  public static final String WHOLE_EVENT = "event";

  private DoorRules() {}

  /** What happened when a player opened a door. */
  public enum Status {
    GRANTED,
    ALREADY_VISITED,
    DAILY_LIMIT
  }

  /** The period a visit counts against: the local day, or the whole event for advent doors. */
  public static String period(DoorSchedule schedule, LocalDate today) {
    return switch (schedule) {
      case DoorSchedule.Daily _ -> today.toString();
      case DoorSchedule.Advent() -> WHOLE_EVENT;
    };
  }

  /**
   * The day door {@code door} opens: the first day for daily doors, day {@code door} for advent.
   */
  public static LocalDate opensOn(DoorSchedule schedule, Occurrence occurrence, int door) {
    return switch (schedule) {
      case DoorSchedule.Daily _ -> occurrence.first();
      case DoorSchedule.Advent() -> occurrence.first().plusDays(door);
    };
  }

  /** Whether door {@code door} is open to visit on {@code today}. */
  public static boolean unlocked(
      DoorSchedule schedule, Occurrence occurrence, int door, LocalDate today) {
    return !today.isBefore(opensOn(schedule, occurrence, door));
  }

  /** The decision for a visit, given the doors already visited in the same period. */
  public static Status claim(DoorSchedule schedule, Set<Integer> visitedInPeriod, int door) {
    if (visitedInPeriod.contains(door)) {
      return Status.ALREADY_VISITED;
    }
    if (schedule instanceof DoorSchedule.Daily(var visits) && visitedInPeriod.size() >= visits) {
      return Status.DAILY_LIMIT;
    }
    return Status.GRANTED;
  }

  /** One weighted outcome. */
  public static Outcome draw(List<Outcome> outcomes, RandomGenerator random) {
    var total = outcomes.stream().mapToInt(Outcome::weight).sum();
    var ticket = random.nextInt(total);
    for (var outcome : outcomes) {
      ticket -= outcome.weight();
      if (ticket < 0) {
        return outcome;
      }
    }
    throw new IllegalStateException("weighted seasonal draw exhausted");
  }
}
