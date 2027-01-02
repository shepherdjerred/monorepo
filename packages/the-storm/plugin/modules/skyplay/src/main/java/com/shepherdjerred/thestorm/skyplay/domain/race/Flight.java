package com.shepherdjerred.thestorm.skyplay.domain.race;

import java.time.Duration;
import java.time.Instant;
import org.jspecify.annotations.Nullable;

/** One racer's way through the rings of a course. */
public final class Flight {

  /** How far past a ring a racer may be before it counts as missed. */
  private static final double MISSED = 20;

  /** Where a racer was, and when. */
  public record Fix(Point at, Instant time) {}

  /** What came of one movement. */
  public enum Step {
    NONE,
    RING,
    FINISHED,
    MISSED
  }

  private final Course course;
  private final double radius;
  private int passed;
  private @Nullable Instant started;
  private Duration time = Duration.ZERO;

  public Flight(Course course, double radius) {
    this.course = course;
    this.radius = radius;
  }

  /** The racer moved in a straight line from {@code from} to {@code to}. */
  public Step move(Fix from, Fix to) {
    var ring = course.ring(passed, radius);
    var crossing = ring.crossing(from.at(), to.at());
    if (crossing.isEmpty()) {
      return ring.past(to.at()) > MISSED ? Step.MISSED : Step.NONE;
    }
    // The server hears of a racer once a tick; where the ring lay on the way says when it was.
    var nanos = Duration.between(from.time(), to.time()).toNanos() * crossing.getAsDouble();
    var at = from.time().plusNanos(Math.round(nanos));
    var start = started;
    if (start == null) {
      start = at;
      started = at;
    }
    passed++;
    if (passed < course.rings().size()) {
      return Step.RING;
    }
    time = Duration.ofMillis(Duration.between(start, at).toMillis());
    return Step.FINISHED;
  }

  /** How many rings are behind the racer, which is also the index of the next one. */
  public int passed() {
    return passed;
  }

  /** How long the clock has run at {@code now}; zero before the first ring. */
  public Duration elapsed(Instant now) {
    return started == null ? Duration.ZERO : Duration.between(started, now);
  }

  /** The finished race's time. */
  public Duration time() {
    if (passed < course.rings().size()) {
      throw new IllegalStateException("the race is not finished");
    }
    return time;
  }
}
