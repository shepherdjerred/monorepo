package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.time.Duration;
import java.util.Set;

/** The storm on the summit of the Storm Spire: lightning in patterns, a gale, and live sparks. */
public record StormBoss(String id, Ground ground, Body body, Storm storm) implements Step {
  /** Spots a player can stand behind when the wind blows. */
  public static final String COVER = "cover";

  /** Spots where sparks appear. */
  public static final String SPARK = "spark";

  @Override
  public Set<String> spots() {
    return Set.of(ground.centre(), COVER, SPARK);
  }

  public record Storm(Patterns patterns, Gale gale, Sparks sparks, Shield shield) {}

  /**
   * How the floor is struck.
   *
   * @param warning how long the floor glows before the strike
   * @param low below this share of its health it strikes twice in a row
   */
  public record Patterns(Duration every, Duration warning, double damage, double low) {
    public Patterns {
      Checks.positive("warning", warning);
      Checks.positive("damage", damage);
      Checks.share("low", low);
      Checks.that(every.compareTo(warning) > 0, "a pattern must land before the next is shown");
    }
  }

  /** Wind from the boss toward the edge, where the floor is charged while it blows. */
  public record Gale(Duration every, Duration warning, Duration blows, Wind wind) {
    public Gale {
      Checks.positive("every", every);
      Checks.positive("warning", warning);
      Checks.positive("blows", blows);
    }
  }

  /**
   * The gale that pushes everyone outward.
   *
   * @param push speed of each gust, in blocks a tick; five come every second
   * @param edge how far from the centre the charged floor begins
   * @param damage every half second on it
   * @param most the largest share of a player's full health that one gale can take, so that it
   *     teaches but never kills somebody who was well
   */
  public record Wind(double push, double edge, double damage, double most) {
    public Wind {
      Checks.positive("push", push);
      Checks.positive("edge", edge);
      Checks.positive("damage", damage);
      Checks.share("most", most);
      Checks.that(most < 1, "one gale must not take all of a player's health");
    }

    /**
     * The damage of one shock.
     *
     * @param shock at this level
     * @param taken from this player by this gale so far
     * @param full the player's full health
     */
    public double shock(double shock, double taken, double full) {
      return Math.clamp(most * full - taken, 0, shock);
    }
  }

  /**
   * Chargers that run at a player and blow up.
   *
   * @param count for one player
   * @param share of its health the boss loses when one blows up next to it
   */
  public record Sparks(Duration every, int count, Blow blow, double share) {
    public Sparks {
      Checks.positive("every", every);
      Checks.that(count >= 1 && count <= 6, "count must be 1 to 6: " + count);
      Checks.share("share", share);
    }
  }

  /**
   * What keeps damage off the boss.
   *
   * @param passes the share of damage that reaches the boss through its shield
   * @param returns how long after it breaks the shield is back
   */
  public record Shield(double passes, Duration returns) {
    public Shield {
      Checks.share("passes", passes);
      Checks.positive("returns", returns);
    }
  }
}
