package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;

/**
 * One question.
 *
 * @param journey from where to where
 * @param budget the most positions to work out steps from
 * @param abilities what the body can do
 * @param tolls what it would rather avoid
 */
public record SearchRequest(Journey journey, int budget, Abilities abilities, Tolls tolls) {

  /** What an automaton's ordinary search may spend, about twice what a vanilla mob does. */
  public static final int ORDINARY_BUDGET = 1200;

  private static final Goal.Guide NO_LORE = (x, y, z) -> 0;

  /**
   * From where to where.
   *
   * @param from where the body's feet really are, on a block's edge or in the air included
   * @param lore how much further the goal is from some cells than it seems, from searches before
   */
  public record Journey(Vec3 from, Goal goal, Goal.Guide lore) {}

  public SearchRequest {
    if (budget < 1) throw new IllegalArgumentException("a search needs a budget");
  }

  /** On foot from {@code from} to {@code goal} with the ordinary budget. */
  public static SearchRequest of(Vec3 from, Goal goal) {
    return new SearchRequest(
        new Journey(from, goal, NO_LORE), ORDINARY_BUDGET, Abilities.ON_FOOT, Tolls.NONE);
  }

  public SearchRequest withBudget(int positions) {
    return new SearchRequest(journey, positions, abilities, tolls);
  }

  public SearchRequest with(Goal.Guide lore) {
    return new SearchRequest(
        new Journey(journey.from(), journey.goal(), lore), budget, abilities, tolls);
  }

  public SearchRequest with(Abilities able) {
    return new SearchRequest(journey, budget, able, tolls);
  }

  public SearchRequest with(Tolls charged) {
    return new SearchRequest(journey, budget, abilities, charged);
  }
}
