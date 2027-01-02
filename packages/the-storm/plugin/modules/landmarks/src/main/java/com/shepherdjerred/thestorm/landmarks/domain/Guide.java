package com.shepherdjerred.thestorm.landmarks.domain;

import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.Set;

/** Chooses the landmark that a player is sent to next. */
public final class Guide {

  /**
   * A landmark with an event.
   *
   * @param id such as {@code storm-spire-3}
   * @param name what players call it
   * @param at where its event begins
   */
  public record Goal(String id, String name, Spot at) {}

  private Guide() {}

  /** The nearest one that the player has never won, or nothing when they have won them all. */
  public static Optional<Goal> next(List<Goal> all, Set<String> won, Spot from) {
    return all.stream()
        .filter(goal -> !won.contains(goal.id()))
        .min(Comparator.comparingDouble(goal -> goal.at().flat(from)));
  }
}
