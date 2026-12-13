package com.shepherdjerred.thestorm.quests.app;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.quests.domain.content.QuestContent;
import com.shepherdjerred.thestorm.quests.domain.engine.Catalog;
import com.shepherdjerred.thestorm.quests.domain.engine.Effect;
import com.shepherdjerred.thestorm.quests.domain.engine.Outcome;
import com.shepherdjerred.thestorm.quests.domain.state.PlayerQuests;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

/** Reports saved quest outcomes to analytics and main-thread completion listeners. */
final class QuestOutcomeEvents {

  private final ProductAnalytics analytics;
  private final List<Consumer<QuestMilestone>> milestones = new ArrayList<>();
  private final List<Consumer<QuestCompletions.Completed>> completions = new ArrayList<>();

  QuestOutcomeEvents(ProductAnalytics analytics) {
    this.analytics = analytics;
  }

  void onMilestone(Consumer<QuestMilestone> listener) {
    milestones.add(listener);
  }

  QuestCompletions.Subscription onCompletion(Consumer<QuestCompletions.Completed> listener) {
    completions.add(listener);
    return () -> completions.remove(listener);
  }

  static int count(QuestContent content, PlayerQuests state) {
    var counted = 0;
    for (var id : state.completions().keySet()) {
      var quest = content.quests().get(id);
      if (quest != null && QuestCompletions.counts(quest.category())) {
        counted++;
      }
    }
    return counted;
  }

  /** Reports effects in order and returns whether the player's counted standing needs updating. */
  boolean publish(UUID player, Outcome outcome, Catalog catalog, boolean ordinarySurvival) {
    var counted = false;
    for (var effect : outcome.effects()) {
      switch (effect) {
        case Effect.Accepted _ ->
            analytics.interaction(player, ProductAnalytics.Action.QUEST_STARTED);
        case Effect.Completed(var id) -> {
          analytics.interaction(player, ProductAnalytics.Action.QUEST_COMPLETED);
          var completion = new QuestCompletions.Completed(player, id, ordinarySurvival);
          List.copyOf(completions).forEach(listener -> listener.accept(completion));
          var quest = catalog.quest(id);
          quest
              .filter(QuestMilestone::worthTelling)
              .ifPresent(found -> {
                var milestone = new QuestMilestone(player, found.name());
                List.copyOf(milestones).forEach(listener -> listener.accept(milestone));
              });
          if (quest.filter(found -> QuestCompletions.counts(found.category())).isPresent()) {
            counted = true;
          }
        }
        default -> {
          /* Progress ticks and automatic rewards are not product interactions. */
        }
      }
    }
    return counted;
  }
}
