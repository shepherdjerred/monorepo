package com.shepherdjerred.thestorm.stats.app;

import com.fasterxml.jackson.annotation.JsonUnwrapped;
import java.util.List;
import java.util.Map;

/**
 * Settlement and Rustworks details on a finished arena run. storm-stats takes them, and {@code
 * emeraldsEarned}, only after it answers {@code arenaRunDetails: true}; until then a run with them
 * waits in the queue. Other arenas leave them null, which leaves them out of the JSON. A run's
 * {@code runId} is its own id, because sending a run again replaces it.
 */
public final class SurvivalWire {
  /** What emeralds can buy, in contract order. */
  public static final List<String> EMERALD_USES =
      List.of(
          "districts",
          "nodes",
          "boons",
          "totems",
          "food",
          "boxes",
          "repairs",
          "enchants",
          "augments",
          "crafting");

  /** Everyone was down, or everyone left. */
  public static final List<String> ENDINGS = List.of("fallen", "left");

  private SurvivalWire() {}

  /** {@code districtsOpened} holds zone ids in the order they opened, without who opened them. */
  public record Run(String ending, List<String> districtsOpened) {
    public Run {
      districtsOpened = List.copyOf(districtsOpened);
    }
  }

  /** What one player bought. Talents are the class choices. */
  public record Upgrades(int augments, int nodes, int boons, int talents) {}

  /**
   * {@code emeraldsSpent} is by use, without zeros. It can pass what the player earned, because
   * emeralds are shared.
   */
  public record Purchases(
      Map<String, Long> emeraldsSpent, int districtsOpened, int boxPulls, Upgrades upgrades) {
    public Purchases {
      emeraldsSpent = Map.copyOf(emeraldsSpent);
    }
  }

  /**
   * {@code deathCauses} adds up to the player's deaths, with {@code unknown} for a death without a
   * cause. It never holds a place.
   */
  public record Player(
      int roundReached, @JsonUnwrapped Purchases purchases, Map<String, Integer> deathCauses) {
    public Player {
      deathCauses = Map.copyOf(deathCauses);
    }
  }
}
