package com.shepherdjerred.thestorm.quests.app;

import com.shepherdjerred.thestorm.quests.domain.model.Quest;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * Saved quest completions. Listeners run on the main thread. Standing counts include story, side,
 * and track quests, and a completion listener receives each named quest as it is saved.
 */
public interface QuestCompletions {

  Subscription subscribe(Consumer<Standing> listener);

  /** How many distinct story, side, and track quests {@code player} has saved, once loaded. */
  OptionalInt counted(UUID player);

  /** Whether an authored quest with this identifier exists. */
  boolean hasQuest(String id);

  /** Subscribes to newly saved completions, including repeatable quests. */
  Subscription onCompletion(Consumer<Completed> listener);

  /**
   * How many counted quests a player has saved.
   *
   * @param player who
   * @param counted distinct story, side, and track quests saved so far
   * @param origin whether this count was restored on join or just earned
   */
  record Standing(UUID player, int counted, Origin origin) {

    public Standing {
      if (counted < 0) {
        throw new IllegalArgumentException("counted quests cannot be negative");
      }
    }

    /** Whether a standing restored saved quests or recorded one just completed. */
    public enum Origin {
      /** Join restored quests that were already saved. */
      LOADED,
      /** A counted quest was just completed. */
      EARNED
    }
  }

  interface Subscription extends AutoCloseable {

    @Override
    void close();
  }

  /**
   * A saved completion with the player's survival eligibility when the quest outcome was decided.
   */
  record Completed(UUID player, String quest, boolean ordinarySurvival) {}

  /** Story, side, and track quests count. Board and hidden quests do not. */
  static boolean counts(Quest.Category category) {
    return switch (category) {
      case STORY, SIDE, TRACK -> true;
      case DAILY, WEEKLY, HIDDEN -> false;
    };
  }
}
