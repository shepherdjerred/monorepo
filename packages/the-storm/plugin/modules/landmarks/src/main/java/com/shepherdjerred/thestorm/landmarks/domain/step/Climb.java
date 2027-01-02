package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.time.Duration;
import java.util.Set;

/**
 * Reach a spot while lightning strikes the floors on the way.
 *
 * @param goal done when somebody is this near
 * @param lesson the first floor, where the rule is learnt
 */
public record Climb(String id, Near goal, Strikes strikes, Lesson lesson) implements Step {
  /** Spots that lightning may strike. */
  public static final String STRIKE = "strike";

  /** Spots under a lightning rod. */
  public static final String ROD = "rod";

  @Override
  public Set<String> spots() {
    return Set.of(goal.spot(), STRIKE, ROD);
  }

  /**
   * How lightning strikes the floors.
   *
   * @param every time between two volleys on a floor
   * @param warning how long a ring shows before the strike
   * @param share how many of a floor's spots one volley strikes, besides those nearest to players
   */
  public record Strikes(Duration every, Duration warning, double share, Blow blow) {
    public Strikes {
      Checks.positive("warning", warning);
      Checks.share("share", share);
      Checks.that(every.compareTo(warning) > 0, "a volley must land before the next is shown");
    }
  }

  /**
   * The floors where the rule is taught.
   *
   * @param parts how many pieces of the building, from the bottom, are the lesson
   * @param warning how long a ring shows there
   * @param damage what is left of the damage there, as a share
   */
  public record Lesson(int parts, Duration warning, double damage) {
    public Lesson {
      Checks.that(parts >= 0, "parts must not be negative");
      Checks.positive("warning", warning);
      Checks.share("damage", damage);
    }
  }
}
