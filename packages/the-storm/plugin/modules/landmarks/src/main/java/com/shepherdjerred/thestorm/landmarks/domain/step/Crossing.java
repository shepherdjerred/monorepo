package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.time.Duration;
import java.util.Set;

/**
 * Cross a long narrow bridge on foot while gusts of wind blow across it. Nothing attacks.
 *
 * @param goal done when somebody who walked the whole way is this near
 * @param stretches how many parts the way has; each must be walked, in any order
 */
public record Crossing(String id, Near goal, int stretches, Gusts gusts) implements Step {
  /** Where the way begins. */
  public static final String START = "start";

  public Crossing {
    Checks.that(stretches >= 2 && stretches <= 20, "stretches must be 2 to 20: " + stretches);
  }

  @Override
  public Set<String> spots() {
    return Set.of(START, goal.spot());
  }

  /**
   * Wind across the way, from a side that changes.
   *
   * @param every time from one gust to the next
   * @param warning how long it is announced
   * @param blows how long it lasts
   * @param push its speed, in blocks a tick, for everybody who does not sneak
   */
  public record Gusts(Duration every, Duration warning, Duration blows, double push) {
    public Gusts {
      Checks.positive("warning", warning);
      Checks.positive("blows", blows);
      Checks.that(
          every.compareTo(warning.plus(blows)) > 0, "a gust must end before the next is announced");
      Checks.that(push > 0 && push <= 1, "push must be above 0 and at most 1: " + push);
    }
  }
}
