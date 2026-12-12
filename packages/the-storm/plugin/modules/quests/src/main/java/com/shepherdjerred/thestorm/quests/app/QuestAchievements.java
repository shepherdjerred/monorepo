package com.shepherdjerred.thestorm.quests.app;

import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;

/** Saved quest and discovery progress for milestone consumers. */
public interface QuestAchievements {
  Subscription subscribeAchievements(Consumer<Progress> listener);

  Optional<Progress> achievementProgress(UUID player);

  /** A snapshot emitted after loading or successfully saving quest state. */
  record Progress(
      UUID player, Map<String, Integer> completions, Set<String> discoveries, boolean loaded) {
    public Progress {
      completions = Map.copyOf(completions);
      discoveries = Set.copyOf(discoveries);
    }
  }

  interface Subscription extends AutoCloseable {
    @Override
    void close();
  }
}
