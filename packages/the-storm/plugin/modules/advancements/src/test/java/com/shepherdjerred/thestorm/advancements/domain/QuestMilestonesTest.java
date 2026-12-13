package com.shepherdjerred.thestorm.advancements.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class QuestMilestonesTest {
  @Test
  void countsBoardCompletionsAndRecognizesRegionalCollection() {
    var earned =
        QuestMilestones.earned(
            Map.of("daily-1", 4, "daily-2", 6, "weekly-1", 5, "the-gate-ledger", 1),
            Set.of("town-harvest", "smiths-stock", "copper-roof", "builders-plank", "daily-loaf"));
    assertThat(earned)
        .contains(
            "a_survival/journal/daily_10",
            "a_survival/journal/weekly_5",
            "a_survival/journal/notes_5",
            "a_survival/journal/notes_spawn",
            "a_survival/journal/the-gate-ledger");
    assertThat(earned).doesNotContain("a_survival/journal/daily_50", "a_survival/journal/notes_10");
  }

  @Test
  void dailyLoginDoesNotCountAsBoardQuest() {
    var earned = QuestMilestones.earned(Map.of("daily-login", 50, "daily-1", 1), Set.of());

    assertThat(earned)
        .contains("a_survival/journal/daily_1")
        .doesNotContain("a_survival/journal/daily_10", "a_survival/journal/daily_50");
  }
}
