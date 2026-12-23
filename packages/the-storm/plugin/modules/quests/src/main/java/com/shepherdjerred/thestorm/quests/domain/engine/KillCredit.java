package com.shepherdjerred.thestorm.quests.domain.engine;

import java.util.Collection;
import java.util.Set;

/** Rejects kills of creatures created for farming, commands, arenas, or quests. */
public final class KillCredit {

  /** Scoreboard tag on creatures this quest module spawned. */
  public static final String QUEST_SPAWNED = "thestorm:quest_spawned";

  /** Scoreboard tag on arena creatures. */
  public static final String ARENA_ENTITY = "thestorm:arena_entity";

  private static final Set<String> FARMED_SPAWNS =
      Set.of("SPAWNER", "TRIAL_SPAWNER", "SPAWNER_EGG", "DISPENSE_EGG", "COMMAND", "CUSTOM");

  private KillCredit() {}

  /**
   * Whether a creature with this original spawn reason, entity type, and these tags counts for a
   * kill quest. Cave spiders are the one exception to the spawner rule: they have no meaningful
   * natural source, so a kill objective for them could never progress if spawner kills were
   * rejected.
   */
  public static boolean eligible(String reason, String entityType, Collection<String> tags) {
    if (tags.contains(QUEST_SPAWNED) || tags.contains(ARENA_ENTITY)) {
      return false;
    }
    if (!FARMED_SPAWNS.contains(reason)) {
      return true;
    }
    return entityType.equals("CAVE_SPIDER")
        && (reason.equals("SPAWNER") || reason.equals("TRIAL_SPAWNER"));
  }
}
