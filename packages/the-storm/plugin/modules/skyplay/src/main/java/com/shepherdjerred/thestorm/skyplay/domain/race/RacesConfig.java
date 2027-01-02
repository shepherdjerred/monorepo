package com.shepherdjerred.thestorm.skyplay.domain.race;

import java.time.Duration;
import java.util.List;

/**
 * Glider races.
 *
 * @param rules the same for every course
 * @param courses every course, in the order players see them
 */
public record RacesConfig(Rules rules, List<Course> courses) {

  /** Faster than this, the server takes a glider for a cheat. */
  private static final double FASTEST = 3;

  public RacesConfig {
    courses = List.copyOf(courses);
    if (courses.isEmpty() || courses.size() > 7) {
      throw new IllegalArgumentException("there must be 1 to 7 courses");
    }
    if (courses.stream().map(Course::id).distinct().count() != courses.size()) {
      throw new IllegalArgumentException("a course is listed twice");
    }
  }

  /**
   * How every race is flown.
   *
   * @param countdown how long a racer waits on the deck
   * @param push the speed, in blocks a tick, that the start and every ring give a racer
   * @param radius from the middle of a ring to its edge
   * @param clear how far from the line racers fly nobody may build
   * @param limit how long a race may last
   */
  public record Rules(
      Duration countdown, double push, double radius, double clear, Duration limit) {
    public Rules {
      if (!countdown.isPositive() || countdown.toSeconds() > 10) {
        throw new IllegalArgumentException("a countdown lasts up to ten seconds");
      }
      if (push < 0.5 || push > FASTEST) {
        throw new IllegalArgumentException("a push gives 0.5 to 3 blocks a tick");
      }
      if (radius < 2 || radius > 16 || clear < radius) {
        throw new IllegalArgumentException(
            "a ring is 2 to 16 blocks to its edge, and all of it stays clear");
      }
      if (limit.compareTo(Duration.ofSeconds(10)) < 0) {
        throw new IllegalArgumentException("a race needs at least ten seconds");
      }
    }
  }
}
