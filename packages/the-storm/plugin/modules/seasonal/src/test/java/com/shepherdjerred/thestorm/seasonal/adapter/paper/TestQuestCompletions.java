package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.function.Consumer;

final class TestQuestCompletions implements QuestCompletions {
  Consumer<Completed> completion = _ -> {};

  @Override
  public Subscription subscribe(Consumer<QuestCompletions.Standing> listener) {
    throw new AssertionError("Seasonal activities subscribe to completions");
  }

  @Override
  public OptionalInt counted(UUID player) {
    return OptionalInt.empty();
  }

  @Override
  public boolean hasQuest(String id) {
    return id.equals("hunt");
  }

  @Override
  public Subscription onCompletion(Consumer<Completed> listener) {
    completion = listener;
    return () -> completion = _ -> {};
  }
}
